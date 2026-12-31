import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { DraftData, HeadsUpInput, HeadsUpItem, Ingredient, IngredientInput, MealEntry, MealType, Recipe, RecipeListItem, RecipeSort, SessionKind } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { ingredients as ingredientsT, mealEntries, recipes as recipesT, steps as stepsT } from '../db/schema.ts';
import { cleanTags, normaliseIngredient } from './draft.ts';
import { detectHeadsUp, normaliseHeadsUp } from './headsup.ts';
import { qtyText, scaleFactor, scaleQty } from './ingredient.ts';
import { photoUrl } from './photo.ts';

/** D1 access for recipes, ingredients, steps and meal entries (plan section 5). */

const DAY = 86_400_000;
const NEW_DAYS = 30;
const MEAL_ORDER: Record<MealType, number> = { breakfast: 0, lunch: 1, dinner: 2, other: 3 };

type RecipeRow = typeof recipesT.$inferSelect;
type MealRow = typeof mealEntries.$inferSelect;

export interface CookedStats {
  times: number;
  last: string | null;
}

/** recipe id -> times cooked and last cooked day, from meal entries that were marked cooked. */
export async function cookedStats(db: Db, ids?: string[]): Promise<Map<string, CookedStats>> {
  const where = ids ? and(isNotNull(mealEntries.recipe_id), isNotNull(mealEntries.cooked_at), inArray(mealEntries.recipe_id, ids))
    : and(isNotNull(mealEntries.recipe_id), isNotNull(mealEntries.cooked_at));
  const rows = await db
    .select({ id: mealEntries.recipe_id, n: sql<number>`count(*)`, last: sql<string>`max(${mealEntries.date})` })
    .from(mealEntries)
    .where(where)
    .groupBy(mealEntries.recipe_id)
    .all();
  return new Map(rows.map((r) => [r.id!, { times: Number(r.n), last: r.last }]));
}

const total = (r: { prep_minutes: number | null; cook_minutes: number | null }) =>
  r.prep_minutes === null && r.cook_minutes === null ? null : (r.prep_minutes ?? 0) + (r.cook_minutes ?? 0);

export function toListItem(r: RecipeRow, stats: CookedStats | undefined, now: number): RecipeListItem {
  const times = stats?.times ?? 0;
  return {
    id: r.id, title: r.title, source_url: r.source_url, source_site: r.source_site, photo_key: r.photo_key,
    photo_url: photoUrl(r.id, r.photo_key, r.updated_at), emoji: r.emoji, servings: r.servings, yield_text: r.yield_text,
    prep_minutes: r.prep_minutes, cook_minutes: r.cook_minutes, tags: r.tags, favourite: r.favourite,
    created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at,
    last_cooked: stats?.last ?? null, times_cooked: times, total_minutes: total(r),
    is_new: times === 0 && r.created_at >= now - NEW_DAYS * DAY, scale: 1,
  } as RecipeListItem;
}

export interface ListQuery {
  q?: string;
  tags?: string[];
  favourite?: boolean;
  quick?: boolean;
  sort?: RecipeSort;
  limit?: number;
}

/** The library: search, filters and the three sorts. Small data set, so filtered in memory. */
export async function listRecipes(db: Db, now: number, query: ListQuery) {
  const rows = await db.select().from(recipesT).all();
  const stats = await cookedStats(db);
  let items = rows.map((r) => toListItem(r, stats.get(r.id), now));
  const allTags = [...new Set(items.flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b));

  const q = query.q?.trim().toLowerCase();
  let ingredientHits: Set<string> | null = null;
  if (q) {
    const ing = await db.select({ recipe_id: ingredientsT.recipe_id, item: ingredientsT.item, raw: ingredientsT.raw }).from(ingredientsT).all();
    ingredientHits = new Set(ing.filter((i) => `${i.item ?? ''} ${i.raw}`.toLowerCase().includes(q)).map((i) => i.recipe_id));
  }
  items = items.filter((i) => {
    if (query.favourite && !i.favourite) return false;
    if (query.quick && !(i.total_minutes !== null && i.total_minutes <= 30)) return false;
    if (query.tags?.length && !query.tags.every((t) => i.tags.some((x) => x.toLowerCase() === t.toLowerCase()))) return false;
    if (q) {
      const hay = `${i.title} ${i.source_site ?? ''} ${i.tags.join(' ')}`.toLowerCase();
      if (!hay.includes(q) && !ingredientHits!.has(i.id)) return false;
    }
    return true;
  });

  const sort = query.sort ?? 'recent';
  if (sort === 'alpha') items.sort((a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }));
  else if (sort === 'not-had-lately') {
    // never cooked first (newest added first), then the longest ago
    items.sort((a, b) => {
      if (!a.last_cooked !== !b.last_cooked) return a.last_cooked ? 1 : -1;
      if (!a.last_cooked) return b.created_at - a.created_at;
      return a.last_cooked < b.last_cooked! ? -1 : a.last_cooked > b.last_cooked! ? 1 : a.title.localeCompare(b.title);
    });
  } else items.sort((a, b) => b.created_at - a.created_at || a.title.localeCompare(b.title));

  const count = items.length;
  return { items: items.slice(0, query.limit ?? 200), tags: allTags, total: count };
}

export function toIngredient(r: typeof ingredientsT.$inferSelect, factor: number): Ingredient {
  const qty = scaleQty(r.qty, factor);
  return {
    id: r.id, position: r.position, raw: r.raw, qty, unit: r.unit, item: r.item, note: r.note, grp: r.grp,
    qty_text: qtyText(qty, r.unit, r.item), unparsed: r.item === null,
  };
}

/** A whole recipe. `servings` scales the ingredient quantities (scale = servings / recipe servings). */
export async function getRecipe(db: Db, now: number, id: string, servings?: number | null): Promise<Recipe | null> {
  const r = await db.select().from(recipesT).where(eq(recipesT.id, id)).get();
  if (!r) return null;
  const [ings, stps, stats] = await Promise.all([
    db.select().from(ingredientsT).where(eq(ingredientsT.recipe_id, id)).orderBy(asc(ingredientsT.position)).all(),
    db.select().from(stepsT).where(eq(stepsT.recipe_id, id)).orderBy(asc(stepsT.position)).all(),
    cookedStats(db, [id]),
  ]);
  const factor = scaleFactor(r.servings, servings);
  let headsUp = r.heads_up;
  if (headsUp === null) {
    headsUp = detectHeadsUp(ings, stps.map((s) => s.text));
    await db.update(recipesT).set({ heads_up: headsUp }).where(eq(recipesT.id, id)); // not a user edit: updated_at stays
  }
  return {
    ...toListItem(r, stats.get(id), now),
    notes: r.notes,
    heads_up: headsUp,
    scale: factor,
    ingredients: ings.map((i) => toIngredient(i, factor)),
    steps: stps.map((s) => ({ position: s.position, text: s.text })),
  };
}

/** Heads-ups of the recipes with these ids, working out (and saving) those never computed. Ids that do not exist are left out. */
export async function headsUpOf(db: Db, ids: string[]): Promise<Map<string, HeadsUpItem[]>> {
  const out = new Map<string, HeadsUpItem[]>();
  if (!ids.length) return out;
  const rows = await db.select({ id: recipesT.id, heads_up: recipesT.heads_up }).from(recipesT).where(inArray(recipesT.id, ids)).all();
  for (const r of rows) {
    if (r.heads_up !== null) {
      out.set(r.id, r.heads_up);
      continue;
    }
    const [ings, stps] = await Promise.all([
      db.select({ raw: ingredientsT.raw, note: ingredientsT.note }).from(ingredientsT).where(eq(ingredientsT.recipe_id, r.id)).all(),
      db.select({ text: stepsT.text }).from(stepsT).where(eq(stepsT.recipe_id, r.id)).all(),
    ]);
    const found = detectHeadsUp(ings, stps.map((x) => x.text));
    await db.update(recipesT).set({ heads_up: found }).where(eq(recipesT.id, r.id));
    out.set(r.id, found);
  }
  return out;
}

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

/** D1 allows 100 bound variables per statement, so multi-row inserts go in small chunks. */
const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

const stepText = (s: string | { text: string }) => (typeof s === 'string' ? s : s.text).trim();

function ingredientRows(recipeId: string, list: IngredientInput[]): (typeof ingredientsT.$inferInsert)[] {
  return list.map((i, position) => {
    const n = normaliseIngredient(i);
    return { recipe_id: recipeId, position, raw: n.raw, qty: n.qty, unit: n.unit, item: n.item, note: n.note, grp: n.grp };
  });
}

export interface RecipeFields {
  title: string;
  source_url?: string | null;
  source_site?: string | null;
  photo_key?: string | null;
  emoji?: string | null;
  servings?: number | null;
  yield_text?: string | null;
  prep_minutes?: number | null;
  cook_minutes?: number | null;
  tags?: string[];
  favourite?: boolean;
  notes?: string | null;
  /** omitted on create: worked out from the ingredients and steps */
  heads_up?: HeadsUpInput[];
  ingredients?: IngredientInput[];
  steps?: (string | { text: string })[];
}

/** Inserts a recipe with its ingredients and steps in one batch. */
export async function createRecipe(db: Db, now: number, input: RecipeFields, createdBy: string | null): Promise<string> {
  const id = newId('rcp');
  const ingRows = ingredientRows(id, input.ingredients ?? []);
  const headsUp = input.heads_up
    ? normaliseHeadsUp(input.heads_up)
    : detectHeadsUp(ingRows, (input.steps ?? []).map(stepText).filter(Boolean));
  const ops = [
    db.insert(recipesT).values({
      id, title: input.title, source_url: input.source_url ?? null, source_site: input.source_site ?? null,
      photo_key: input.photo_key ?? null, emoji: input.emoji ?? null, servings: input.servings ?? null,
      yield_text: input.yield_text ?? null, prep_minutes: input.prep_minutes ?? null, cook_minutes: input.cook_minutes ?? null,
      tags: cleanTags(input.tags ?? []), favourite: input.favourite ?? false, notes: input.notes ?? null, heads_up: headsUp,
      created_by: createdBy, created_at: now, updated_at: now,
    }),
  ];
  for (const c of chunks(ingRows, 10)) ops.push(db.insert(ingredientsT).values(c) as never);
  const st = (input.steps ?? []).map(stepText).filter(Boolean).map((text, position) => ({ recipe_id: id, position, text }));
  for (const c of chunks(st, 30)) ops.push(db.insert(stepsT).values(c) as never);
  await db.batch(ops as [(typeof ops)[0], ...typeof ops]);
  return id;
}

/** Updates the given fields; `ingredients` / `steps`, when present, replace the whole list. False when no such recipe. */
export async function updateRecipe(db: Db, now: number, id: string, input: Partial<RecipeFields>): Promise<boolean> {
  const set: Partial<typeof recipesT.$inferInsert> = { updated_at: now };
  if (input.title !== undefined) set.title = input.title;
  if (input.source_url !== undefined) set.source_url = input.source_url;
  if (input.source_site !== undefined) set.source_site = input.source_site;
  if (input.photo_key !== undefined) set.photo_key = input.photo_key;
  if (input.emoji !== undefined) set.emoji = input.emoji;
  if (input.servings !== undefined) set.servings = input.servings;
  if (input.yield_text !== undefined) set.yield_text = input.yield_text;
  if (input.prep_minutes !== undefined) set.prep_minutes = input.prep_minutes;
  if (input.cook_minutes !== undefined) set.cook_minutes = input.cook_minutes;
  if (input.tags !== undefined) set.tags = cleanTags(input.tags);
  if (input.favourite !== undefined) set.favourite = input.favourite;
  if (input.notes !== undefined) set.notes = input.notes;
  if (input.heads_up !== undefined) set.heads_up = normaliseHeadsUp(input.heads_up);
  const updated = await db.update(recipesT).set(set).where(eq(recipesT.id, id)).returning({ id: recipesT.id });
  if (!updated.length) return false;
  const ops: unknown[] = [];
  if (input.ingredients !== undefined) {
    ops.push(db.delete(ingredientsT).where(eq(ingredientsT.recipe_id, id)));
    for (const c of chunks(ingredientRows(id, input.ingredients), 10)) ops.push(db.insert(ingredientsT).values(c));
  }
  if (input.steps !== undefined) {
    ops.push(db.delete(stepsT).where(eq(stepsT.recipe_id, id)));
    const rows = input.steps.map(stepText).filter(Boolean).map((text, position) => ({ recipe_id: id, position, text }));
    for (const c of chunks(rows, 30)) ops.push(db.insert(stepsT).values(c));
  }
  if (ops.length) await db.batch(ops as never);
  return true;
}

/** Recipe fields from a reviewed draft. */
export function draftToRecipe(d: DraftData): RecipeFields {
  return {
    title: d.title, source_url: d.source_url ?? null, source_site: d.source_site ?? null, photo_key: d.photo_key ?? null,
    emoji: d.emoji ?? null, servings: d.servings, yield_text: d.yield_text ?? null, prep_minutes: d.prep_minutes,
    cook_minutes: d.cook_minutes, tags: d.tags,
    // the model's own list wins; when it found none the phrase scan runs on save (createRecipe)
    ...(d.heads_up?.length ? { heads_up: d.heads_up } : {}),
    ingredients: d.ingredients.map((i) => ({ raw: i.raw, qty: i.qty, unit: i.unit, item: i.item, note: i.note, grp: i.grp })),
    steps: d.steps,
  };
}

/** Deletes a recipe. Meal entries that used it keep their row as plain text so the plan does not lose days. */
export async function deleteRecipe(db: Db, id: string): Promise<{ deleted: boolean; photo_key: string | null }> {
  const r = await db.select({ photo_key: recipesT.photo_key, title: recipesT.title }).from(recipesT).where(eq(recipesT.id, id)).get();
  if (!r) return { deleted: false, photo_key: null };
  await db.batch([
    db.update(mealEntries).set({ recipe_id: null, free_text: r.title }).where(eq(mealEntries.recipe_id, id)),
    db.delete(ingredientsT).where(eq(ingredientsT.recipe_id, id)),
    db.delete(stepsT).where(eq(stepsT.recipe_id, id)),
    db.delete(recipesT).where(eq(recipesT.id, id)),
  ]);
  return { deleted: true, photo_key: r.photo_key };
}

// ---- meal entries -------------------------------------------------------------------------------------------

export function toMealEntry(
  m: MealRow,
  r: Pick<RecipeRow, 'title' | 'photo_key' | 'emoji' | 'prep_minutes' | 'cook_minutes' | 'servings' | 'tags' | 'favourite' | 'updated_at' | 'id'> | undefined,
): MealEntry {
  return {
    id: m.id, date: m.date, meal: m.meal, position: m.position, recipe_id: r ? m.recipe_id : null, free_text: m.free_text,
    title: r?.title ?? m.free_text ?? '', photo_url: r ? photoUrl(r.id, r.photo_key, r.updated_at) : null, emoji: r?.emoji ?? null,
    servings: m.servings, note: m.note, cooked_at: m.cooked_at, added_by: m.added_by, total_minutes: r ? total(r) : null,
    recipe_servings: r?.servings ?? null, tags: r?.tags ?? [], favourite: r?.favourite ?? false,
  };
}

/** Entries in the inclusive day range, in day, breakfast-lunch-dinner-other and position order. */
export async function mealsInRange(db: Db, from: string, to: string): Promise<MealEntry[]> {
  const rows = await db.select().from(mealEntries).where(and(sql`${mealEntries.date} >= ${from}`, sql`${mealEntries.date} <= ${to}`)).all();
  const ids = [...new Set(rows.map((r) => r.recipe_id).filter((x): x is string => !!x))];
  const rs = ids.length ? await db.select().from(recipesT).where(inArray(recipesT.id, ids)).all() : [];
  const byId = new Map(rs.map((r) => [r.id, r]));
  return rows
    .map((m) => toMealEntry(m, m.recipe_id ? byId.get(m.recipe_id) : undefined))
    .sort((a, b) => a.date.localeCompare(b.date) || MEAL_ORDER[a.meal] - MEAL_ORDER[b.meal] || a.position - b.position);
}

export async function mealEntryById(db: Db, id: string): Promise<MealEntry | null> {
  const m = await db.select().from(mealEntries).where(eq(mealEntries.id, id)).get();
  if (!m) return null;
  const r = m.recipe_id ? await db.select().from(recipesT).where(eq(recipesT.id, m.recipe_id)).get() : undefined;
  return toMealEntry(m, r);
}

/**
 * Who is acting: the signed-in member, else the device name (frames). A frame may name the household member at its
 * screen ("Who's adding?"), so `requested` (already validated as a member id by the route) wins for frames only.
 */
export const actorOf = (session: { kind: SessionKind; member_id: string | null; device_name: string } | null, requested?: string | null): string | null =>
  session?.kind === 'frame' && requested ? requested : session ? session.member_id ?? session.device_name : null;

/** Who to credit as a recipe/draft creator: the signed-in member's id; frames (no member) and signed-out give null. */
export const creatorOf = (session: { member_id: string | null } | null): string | null => session?.member_id ?? null;
