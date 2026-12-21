import type { DraftCounts, DraftData, DraftIngredient, IngredientInput } from '@fd/shared';
import { z } from 'zod';
import { HEADS_UP_KINDS, MAX_HEADS_UP, MAX_HEADS_UP_TEXT, normaliseHeadsUp } from './headsup.ts';
import { canonicalUnitItem, normaliseUnit, parseIngredient, parseNumber } from './ingredient.ts';

/** Draft and recipe-input schemas, normalisation of model/page output, and review counts (plan section 5). */

const text = (max: number) => z.string().trim().max(max);
const nullableText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), text(max).nullable().optional()).transform((v) => v ?? null);

/** A number, or a string such as "1/2" or "1½" (models sometimes quote amounts). */
const qtySchema = z
  .preprocess((v) => (typeof v === 'string' ? parseNumber(v) : v), z.number().finite().min(0).max(100000).nullable().optional())
  .transform((v) => v ?? null);
const minutes = z.number().int().min(0).max(100000).nullable().optional().transform((v) => v ?? null);

/** Only keys our own import wrote (recipes/<name>.<ext>) can be attached to a recipe or draft. */
const photoKey = z.string().regex(/^recipes\/[\w.-]{1,120}$/).nullish().transform((v) => v ?? null);

export const flagSchema = z.enum(['guessed', 'missing', 'unparsed']);

export const draftIngredientSchema = z.object({
  raw: text(400).min(1),
  qty: qtySchema,
  unit: nullableText(30),
  item: nullableText(200),
  note: nullableText(300),
  grp: nullableText(80),
  flag: flagSchema.nullish().transform((v) => v ?? undefined),
});

/** Heads-ups from the model: lenient (a bad kind becomes "other", a bad item is dropped) so they never fail a whole draft. */
const draftHeadsUpSchema = z.preprocess(
  (v) => (Array.isArray(v) ? v.filter((i) => i && typeof i === 'object' && typeof (i as { text?: unknown }).text === 'string') : undefined),
  z.array(z.object({
    text: z.string(),
    kind: z.enum(HEADS_UP_KINDS).catch('other'),
    lead_minutes: z.number().finite().min(0).max(100000).nullable().catch(null),
  })).optional(),
).transform((v) => normaliseHeadsUp(v ?? []));

/** Heads-ups in a request body: strict, at most MAX_HEADS_UP. */
const headsUpInputSchema = z.array(z.object({
  text: text(MAX_HEADS_UP_TEXT).min(1),
  kind: z.enum(HEADS_UP_KINDS).optional(),
  lead_minutes: z.number().int().min(0).max(100000).nullable().optional(),
})).max(MAX_HEADS_UP);

export const draftDataSchema = z.object({
  title: text(200).min(1),
  servings: z.number().int().min(1).max(1000).nullable().optional().transform((v) => v ?? null),
  prep_minutes: minutes,
  cook_minutes: minutes,
  tags: z.array(text(40)).max(12).optional().transform((v) => v ?? []),
  ingredients: z.array(draftIngredientSchema).max(150).optional().transform((v) => v ?? []),
  steps: z.array(text(2000)).max(80).optional().transform((v) => v ?? []),
  source_url: nullableText(2000),
  source_site: nullableText(200),
  emoji: nullableText(16),
  yield_text: nullableText(100),
  heads_up: draftHeadsUpSchema,
  photo_key: photoKey,
});

const ingredientInputSchema = z.object({
  raw: text(400).min(1),
  qty: qtySchema.optional(),
  unit: nullableText(30).optional(),
  item: nullableText(200).optional(),
  note: nullableText(300).optional(),
  grp: nullableText(80).optional(),
});

/** POST /api/recipes body. PATCH uses `.partial()` of the same fields. */
export const recipeInputSchema = z.object({
  title: text(200).min(1),
  source_url: nullableText(2000).optional(),
  source_site: nullableText(200).optional(),
  photo_key: photoKey.optional(),
  emoji: nullableText(16).optional(),
  servings: z.number().int().min(1).max(1000).nullable().optional(),
  yield_text: nullableText(100).optional(),
  prep_minutes: z.number().int().min(0).max(100000).nullable().optional(),
  cook_minutes: z.number().int().min(0).max(100000).nullable().optional(),
  tags: z.array(text(40).min(1)).max(20).optional(),
  favourite: z.boolean().optional(),
  notes: nullableText(5000).optional(),
  heads_up: headsUpInputSchema.optional(),
  ingredients: z.array(ingredientInputSchema).max(150).optional(),
  steps: z.array(z.union([text(2000).min(1), z.object({ text: text(2000).min(1) })])).max(80).optional(),
});
export const patchRecipeSchema = recipeInputSchema.partial();

const MAX_TAGS = 12;
export const cleanTags = (tags: string[]): string[] => {
  const out: string[] = [];
  for (const t of tags.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)) {
    if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, MAX_TAGS);
};

/**
 * Makes an ingredient row consistent: units normalised ("cups" -> "cup"), lines that carry only `raw` parsed, and
 * lines with no usable item marked unparsed.
 */
export function normaliseIngredient(i: IngredientInput & { flag?: DraftIngredient['flag'] }): DraftIngredient {
  const bare = i.qty == null && !i.unit && !i.item;
  if (bare) {
    const { heading: _h, ...p } = parseIngredient(i.raw);
    return { ...p, grp: i.grp ?? null, flag: i.flag ?? p.flag, note: i.note ?? p.note };
  }
  const unit = i.unit ? normaliseUnit(i.unit) ?? i.unit.toLowerCase() : null;
  const item = i.item ? i.item.toLowerCase() : null;
  const c = canonicalUnitItem(item, unit);
  const out: DraftIngredient = { raw: i.raw, qty: i.qty ?? null, unit: c.unit, item: c.item, note: i.note ?? null, grp: i.grp ?? null };
  if (i.flag) out.flag = i.flag;
  else if (!c.item) out.flag = 'unparsed';
  return out;
}

const EMOJI: [RegExp, string][] = [
  [/pizza/i, '🍕'], [/burger/i, '🍔'], [/taco|fajita|burrito|quesadilla|enchilada/i, '🌮'], [/pasta|rigatoni|spaghetti|penne|lasagn|mac(aroni)?\b|noodle/i, '🍝'],
  [/chili|stew|soup|chowder/i, '🍲'], [/curry|katsu/i, '🍛'], [/salmon|fish|shrimp|cod\b|tuna/i, '🐟'], [/salad|bowl/i, '🥗'],
  [/pancake|waffle|french toast/i, '🥞'], [/cookie|brownie|biscuit/i, '🍪'], [/cake|cupcake|muffin|pie\b/i, '🍰'], [/bread|loaf|bun\b|roll/i, '🍞'],
  [/rice|tofu|stir[- ]fry/i, '🍚'], [/chicken|turkey/i, '🍗'], [/steak|beef|pork|ribs|roast/i, '🥩'], [/egg|omelet|frittata/i, '🍳'],
  [/potato|fries/i, '🥔'], [/oat|granola|porridge/i, '🥣'],
];
export const guessEmoji = (title: string): string => EMOJI.find(([re]) => re.test(title))?.[1] ?? '🍽️';

/** Counts for the review banner ("Read 9, Guessed 1, No amount 1"). */
export function draftCounts(d: DraftData | null): DraftCounts {
  const c: DraftCounts = { read: 0, guessed: 0, missing: 0, unparsed: 0 };
  for (const i of d?.ingredients ?? []) {
    if (i.flag === 'guessed') c.guessed++;
    else if (i.flag === 'missing') c.missing++;
    else if (i.flag === 'unparsed' || !i.item) c.unparsed++;
    else c.read++;
  }
  return c;
}

/** Cleans a draft from a page, a model or a PATCH: ingredient fields normalised, tags tidied, a fallback emoji when there is no photo. */
export function normaliseDraft(d: DraftData): DraftData {
  const out: DraftData = {
    ...d,
    tags: cleanTags(d.tags),
    ingredients: d.ingredients.map((i) => normaliseIngredient(i)),
    steps: d.steps.map((s) => s.trim()).filter(Boolean),
  };
  if (!out.emoji && !out.photo_key) out.emoji = guessEmoji(out.title);
  return out;
}

/**
 * Validates untrusted model output with zod and retries (plan: "output is checked with zod with one retry"; `attempts`
 * defaults to 2). `generate` is called again on a parse failure or a throw. The last failure is rethrown: a schema
 * mismatch as the ZodError, so its first issue (`path:code`) can be reported. Pass 1 to validate a result without calling
 * `generate` again (the extractor already retries).
 */
export async function validateWithRetry(generate: () => Promise<unknown>, attempts = 2): Promise<DraftData> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const raw = await generate();
      const value = typeof raw === 'string' ? JSON.parse(stripFence(raw)) : raw;
      const parsed = draftDataSchema.safeParse(value);
      if (parsed.success) return parsed.data;
      last = parsed.error;
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error('extraction failed');
}

const stripFence = (s: string) => s.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');

/** Cuts oversize page or model output down to the schema's limits so a long page still imports. */
export function clampDraft(d: DraftData): DraftData {
  return {
    ...d,
    title: d.title.slice(0, 200),
    tags: d.tags.slice(0, 12).map((t) => t.slice(0, 40)),
    ingredients: d.ingredients.slice(0, 150).map((i) => ({ ...i, raw: i.raw.slice(0, 400), note: i.note?.slice(0, 300) ?? null })),
    steps: d.steps.slice(0, 80).map((s) => s.slice(0, 2000)),
    ...(d.heads_up ? { heads_up: d.heads_up.slice(0, MAX_HEADS_UP).map((h) => ({ ...h, text: h.text.slice(0, MAX_HEADS_UP_TEXT) })) } : {}),
  };
}
