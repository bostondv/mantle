import { and, eq, isNull } from 'drizzle-orm';
import type { Suggestion, SuggestionReason } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { AppEnv } from '../env.ts';
import { addDays, dayOf, zonedToInstant } from '../lib/time.ts';
import { combineGroceries, taskItemName } from '../meals/grocery.ts';
import type { ShopIngredient } from '../meals/grocery.ts';
import { scaleFactor, sentenceCase } from '../meals/ingredient.ts';
import { getRecipe, mealsInRange } from '../meals/store.ts';
import { loadPantry } from '../routes/pantry.ts';
import { groceryListIdOf, type ListRow } from './store.ts';

const { listItems } = schema;
type Household = AppEnv['Variables']['household'];

/** "Buy again" suggestions for a shopping list (GET /api/lists/:id/suggestions). Scoring is in small pure functions below. */

export const MAX_SUGGESTIONS = 12;
/** Planned-meal ingredients are capped so they never crowd out what the family buys again and again. */
export const MAX_MEAL = 5;
export const STARTER_BELOW = 6;
const RECENT_DAYS = 45;
const DUE_RATIO = 0.8;

/** Lowercase, trimmed, whitespace collapsed, a simple plural "s" dropped ("Bananas" and "banana" match; "glass" does not). */
export function normalise(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');
}

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** "Every ~5 days", "Every ~week", "Every ~2 weeks", "Every ~month", "Every ~2 months". */
export function cadenceText(medianDays: number): string {
  const days = Math.round(medianDays);
  if (days <= 1) return 'Every ~day';
  if (days < 7) return `Every ~${days} days`;
  if (medianDays < 24) {
    const weeks = Math.round(medianDays / 7);
    return weeks <= 1 ? 'Every ~week' : `Every ~${weeks} weeks`;
  }
  const months = Math.round(medianDays / 30);
  return months <= 1 ? 'Every ~month' : `Every ~${months} months`;
}

/** "Bought today", "Bought yesterday", "Bought 3 days ago", "Bought last week", "Bought 3 weeks ago", "Bought about a month ago". */
export function agoText(days: number): string {
  if (days <= 0) return 'Bought today';
  if (days === 1) return 'Bought yesterday';
  if (days < 7) return `Bought ${days} days ago`;
  if (days < 14) return 'Bought last week';
  if (days < 28) return `Bought ${Math.floor(days / 7)} weeks ago`;
  return 'Bought about a month ago';
}

export interface Scored {
  reason: 'due' | 'often' | 'recent';
  detail: string;
  /** Higher is better within its reason. */
  score: number;
}

/**
 * Classifies one item from the household-zone day numbers of its purchases (one per calendar day, ascending) and today's.
 * due: 3+ purchases and the days since the last are at least 0.8 x the median gap. often: 2+ purchases. recent: one, within 45 days.
 */
export function classify(purchaseDays: number[], today: number): Scored | null {
  const n = purchaseDays.length;
  if (n === 0) return null;
  const since = Math.max(0, today - purchaseDays[n - 1]!);
  if (n >= 3) {
    const gaps = purchaseDays.slice(1).map((d, i) => d - purchaseDays[i]!);
    const med = Math.max(1, median(gaps));
    if (since >= DUE_RATIO * med) return { reason: 'due', detail: cadenceText(med), score: since / med };
  }
  if (n >= 2) return { reason: 'often', detail: `Bought ${n} times`, score: n * 1e6 - since };
  if (since <= RECENT_DAYS) return { reason: 'recent', detail: agoText(since), score: -since };
  return null;
}

const STARTERS: { keys: RegExp; items: string[] }[] = [
  { keys: /groceries|grocery|supermarket|food/, items: ['Milk', 'Eggs', 'Bread', 'Butter', 'Bananas', 'Onions', 'Chicken', 'Rice'] },
  { keys: /costco|bulk|warehouse/, items: ['Paper towels', 'Toilet paper', 'Laundry detergent', 'Eggs', 'Butter', 'Frozen berries', 'Olive oil', 'Coffee'] },
  { keys: /hardware|home depot|canadian tire|rona/, items: ['Light bulbs', 'Batteries', 'Duct tape', 'Screws', 'Painter\'s tape', 'Garbage bags', 'WD-40', 'Furnace filter'] },
  { keys: /pharmacy|drug|shoppers/, items: ['Ibuprofen', 'Acetaminophen', 'Band-Aids', 'Toothpaste', 'Shampoo', 'Sunscreen', 'Allergy pills', 'Cough syrup'] },
  { keys: /party|birthday/, items: ['Balloons', 'Candles', 'Cake', 'Paper plates', 'Napkins', 'Ice', 'Juice boxes', 'Wrapping paper'] },
  { keys: /baby/, items: ['Diapers', 'Wipes', 'Formula', 'Diaper cream', 'Baby wash', 'Pacifiers', 'Onesies', 'Bibs'] },
  { keys: /pet|dog|cat/, items: ['Dog food', 'Cat food', 'Treats', 'Cat litter', 'Poop bags', 'Chew toys', 'Flea treatment', 'Pet shampoo'] },
  { keys: /camping/, items: ['Firewood', 'Bug spray', 'Marshmallows', 'Propane', 'Matches', 'Sunscreen', 'Trail mix', 'Batteries'] },
  { keys: /school/, items: ['Notebooks', 'Pencils', 'Binders', 'Glue sticks', 'Backpack', 'Lunch box', 'Erasers', 'Calculator'] },
];

/** Common items for a list with this title, from the keyword map. Empty when nothing matches. */
export function starterItems(listTitle: string): string[] {
  const t = listTitle.toLowerCase();
  const out: string[] = [];
  for (const s of STARTERS) if (s.keys.test(t)) out.push(...s.items);
  return out;
}

const dayNumber = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
const REASON_ORDER: SuggestionReason[] = ['meal', 'due', 'often', 'recent', 'starter'];

/** Orders (by reason, then score), drops duplicates by normalised title and anything open, keeps at most MAX_MEAL meal ingredients, caps at 12. */
export function assemble(cands: (Suggestion & { score?: number })[], open: Set<string>): Suggestion[] {
  const sorted = [...cands].sort((a, b) => REASON_ORDER.indexOf(a.reason) - REASON_ORDER.indexOf(b.reason) || (b.score ?? 0) - (a.score ?? 0));
  const seen = new Set(open);
  const out: Suggestion[] = [];
  let meals = 0;
  for (const c of sorted) {
    const k = normalise(c.title);
    if (!k || seen.has(k)) continue;
    if (c.reason === 'meal' && meals >= MAX_MEAL) continue;
    if (c.reason === 'meal') meals++;
    seen.add(k);
    out.push({ title: c.title, reason: c.reason, detail: c.detail });
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}

type Cand = Suggestion & { score?: number };

async function historyCandidates(db: Db, listId: string, tz: string, now: number, open: Set<string>): Promise<Cand[]> {
  const rows = await db.select().from(listItems).where(and(eq(listItems.list_id, listId), eq(listItems.completed, true))).all();
  const today = dayNumber(dayOf(now, tz));
  const byKey = new Map<string, { title: string; latest: number; days: Set<number> }>();
  for (const r of rows) {
    const k = normalise(r.title);
    if (!k || open.has(k)) continue;
    const e = byKey.get(k) ?? { title: r.title, latest: -1, days: new Set<number>() };
    if (r.updated_at >= e.latest) { e.latest = r.updated_at; e.title = r.title.trim().replace(/\s+/g, ' '); }
    e.days.add(dayNumber(dayOf(r.updated_at, tz)));
    byKey.set(k, e);
  }
  const out: Cand[] = [];
  for (const e of byKey.values()) {
    const s = classify([...e.days].sort((a, b) => a - b), today);
    if (s) out.push({ title: e.title, reason: s.reason, detail: s.detail, score: s.score });
  }
  return out;
}

async function mealCandidates(db: Db, h: Household, now: number, onList: string[]): Promise<Cand[]> {
  const tz = h.timezone;
  const today = dayOf(now, tz);
  const entries = (await mealsInRange(db, today, addDays(today, 6))).filter((e) => e.recipe_id && e.cooked_at == null);
  if (!entries.length) return [];
  const shop: ShopIngredient[] = [];
  const firstDate = new Map<string, string>(); // recipe title -> earliest planned day
  for (const e of entries) {
    const r = await getRecipe(db, now, e.recipe_id!);
    if (!r) continue;
    const factor = scaleFactor(r.servings, e.servings);
    for (const i of r.ingredients) shop.push({ raw: i.raw, qty: i.qty, unit: i.unit, item: i.item, recipe: r.title, factor });
    if (!firstDate.has(r.title)) firstDate.set(r.title, e.date);
  }
  const lines = combineGroceries(shop, await loadPantry(db), onList);
  const out: Cand[] = [];
  lines.forEach((l, i) => {
    if (l.unparsed || l.pantry || l.on_list || !l.item) return;
    const recipe = [...l.for].sort((a, b) => (firstDate.get(a) ?? '').localeCompare(firstDate.get(b) ?? ''))[0];
    if (!recipe) return;
    const date = firstDate.get(recipe)!;
    const wd = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz }).format(new Date(zonedToInstant(date, 12, 0, tz)));
    out.push({ title: sentenceCase(l.item), reason: 'meal', detail: `For ${wd}: ${recipe}`, score: -i });
  });
  return out;
}

export async function suggestionsFor(db: Db, h: Household, list: ListRow, now: number): Promise<Suggestion[]> {
  if (list.kind === 'todo' && h.groceryList !== list.id) return []; // the grocery list is always a shopping list
  const tz = h.timezone;
  // everything still on the list, open or ticked ("In the cart"): neither is worth suggesting
  const openRows = await db.select({ title: listItems.title }).from(listItems)
    .where(and(eq(listItems.list_id, list.id), isNull(listItems.deleted_at))).all();
  const openTitles = openRows.map((r) => r.title);
  const open = new Set(openTitles.map(normalise));
  const cands: Cand[] = await historyCandidates(db, list.id, tz, now, open);
  if ((await groceryListIdOf(db, h)) === list.id) {
    const meals = await mealCandidates(db, h, now, openTitles.map(taskItemName));
    cands.push(...meals);
  }
  let out = assemble(cands, open);
  if (out.length < STARTER_BELOW) {
    const starters: Cand[] = starterItems(list.title).map((title) => ({ title, reason: 'starter', detail: `Common for ${list.title}` }));
    out = assemble([...out, ...starters], open);
  }
  return out;
}
