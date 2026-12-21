import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { SuggestionsResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { agoText, assemble, cadenceText, classify, median, normalise, starterItems } from '../src/lists/suggest.ts';
import { env, signedInRequest } from './helpers.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';

const db = getDb(env.DB);
const NOW = Date.parse('2026-10-12T15:20:00-04:00'); // the fixed clock
const DAY = 86_400_000;

let seq = 0;
/** A ticked item bought `daysAgo` days before the fixed clock; `cleared` also tombstones it. */
async function bought(listId: string, title: string, daysAgo: number, cleared = true) {
  const at = NOW - daysAgo * DAY;
  await db.insert(schema.listItems).values({
    id: `h-${++seq}`, list_id: listId, title, notes: null, starred: false, due: null, completed: true, position: 0,
    created_by: null, created_at: at - 1000, updated_at: at, deleted_at: cleared ? at : null,
  });
}
async function open(listId: string, title: string) {
  await db.insert(schema.listItems).values({
    id: `o-${++seq}`, list_id: listId, title, notes: null, starred: false, due: null, completed: false, position: 0,
    created_by: null, created_at: 0, updated_at: 0, deleted_at: null,
  });
}
async function suggestions(id: string) {
  const as = await signedInRequest();
  const res = await as.get(`/api/lists/${id}/suggestions`);
  expect(res.status).toBe(200);
  return (await as.json<SuggestionsResponse>(res)).suggestions;
}

describe('suggestion scoring (pure)', () => {
  it('normalises case, spaces and a simple plural', () => {
    expect(normalise('  Bananas ')).toBe('banana');
    expect(normalise('Red   ONION')).toBe('red onion');
    expect(normalise('Glass')).toBe('glass');
    expect(normalise('Gas')).toBe('gas');
    expect(normalise('Eggs')).toBe('egg');
  });

  it('median of odd and even sets', () => {
    expect(median([7, 7, 8])).toBe(7);
    expect(median([2, 4])).toBe(3);
  });

  it('words the cadence and the age readably', () => {
    expect(cadenceText(5)).toBe('Every ~5 days');
    expect(cadenceText(7)).toBe('Every ~week');
    expect(cadenceText(14)).toBe('Every ~2 weeks');
    expect(cadenceText(30)).toBe('Every ~month');
    expect(cadenceText(61)).toBe('Every ~2 months');
    expect(agoText(0)).toBe('Bought today');
    expect(agoText(1)).toBe('Bought yesterday');
    expect(agoText(3)).toBe('Bought 3 days ago');
    expect(agoText(9)).toBe('Bought last week');
    expect(agoText(21)).toBe('Bought 3 weeks ago');
    expect(agoText(40)).toBe('Bought about a month ago');
  });

  it('classifies due, often, recent and nothing', () => {
    // weekly, last 8 days ago: 8 >= 0.8 * 7
    expect(classify([100, 107, 114], 122)).toMatchObject({ reason: 'due', detail: 'Every ~week' });
    // weekly but bought 2 days ago: not due, so often
    expect(classify([100, 107, 114], 116)).toMatchObject({ reason: 'often', detail: 'Bought 3 times' });
    expect(classify([100, 150], 160)).toMatchObject({ reason: 'often', detail: 'Bought 2 times' });
    expect(classify([150], 160)).toMatchObject({ reason: 'recent', detail: 'Bought last week' });
    expect(classify([100], 160)).toBeNull();
    expect(classify([], 160)).toBeNull();
    // the more overdue, the higher the score
    expect(classify([100, 107, 114], 130)!.score).toBeGreaterThan(classify([100, 107, 114], 122)!.score);
  });

  it('assembles by reason order, drops duplicates and open titles, caps at 12', () => {
    const mk = (title: string, reason: 'due' | 'often' | 'recent' | 'meal', score = 0) => ({ title, reason, detail: '', score });
    const out = assemble([mk('Z', 'recent'), mk('B', 'often', 1), mk('Milk', 'due', 1), mk('milks', 'due', 5), mk('Open', 'often'), mk('Meal', 'meal')], new Set(['open']));
    expect(out.map((s) => s.title)).toEqual(['Meal', 'milks', 'B', 'Z']);
    const many = Array.from({ length: 20 }, (_, i) => mk(`Item ${String.fromCharCode(97 + i)}`, 'often'));
    expect(assemble(many, new Set())).toHaveLength(12);
  });

  it('keeps at most 5 meal ingredients so history still shows', () => {
    const mk = (title: string, reason: 'due' | 'meal') => ({ title, reason, detail: '' });
    const meals = Array.from({ length: 12 }, (_, i) => mk(`Meal ${String.fromCharCode(97 + i)}`, 'meal'));
    const out = assemble([...meals, mk('Milk', 'due'), mk('Eggs', 'due')], new Set());
    expect(out.filter((s) => s.reason === 'meal')).toHaveLength(5);
    expect(out.map((s) => s.title)).toEqual(expect.arrayContaining(['Milk', 'Eggs']));
  });

  it('knows starters by list title', () => {
    expect(starterItems('Costco')[0]).toBe('Paper towels');
    expect(starterItems('Hardware store')).toContain('Batteries');
    expect(starterItems('Weekend errands')).toEqual([]);
  });
});

describe('GET /api/lists/:id/suggestions', () => {
  beforeEach(async () => {
    await resetLists();
    await seedAppLists();
    await db.delete(schema.mealEntries);
    await db.delete(schema.ingredients);
    await db.delete(schema.recipes);
    await db.delete(schema.pantryStaples);
    for (const l of ['groceries', 'costco', 'hardware']) await db.delete(schema.listItems).where(eq(schema.listItems.list_id, l));
  });

  it('is empty for a to-do list and 404 for an unknown or archived list', async () => {
    await bought('weekend', 'Mow lawn', 3);
    expect(await suggestions('weekend')).toEqual([]);
    const as = await signedInRequest();
    expect((await as.get('/api/lists/nope/suggestions')).status).toBe(404);
    await db.update(schema.lists).set({ archived_at: 1 }).where(eq(schema.lists.id, 'hardware'));
    expect((await as.get('/api/lists/hardware/suggestions')).status).toBe(404);
  });

  it('classifies due, often and recent, in that order, and leaves out open items and uncompleted deletes', async () => {
    for (const d of [8, 15, 22, 29]) await bought('hardware', 'Screws', d); // weekly, 8 days ago: due
    for (const d of [4, 11, 18]) await bought('hardware', 'Tape', d); // weekly, 4 days ago: often
    await bought('hardware', 'Bulbs', 6);
    await bought('hardware', 'Glue', 40);
    await bought('hardware', 'Old thing', 90); // too long ago
    await bought('hardware', 'Nails', 2);
    await open('hardware', 'nails'); // open: excluded
    await bought('hardware', 'Sandpaper sheets', 3, false); // ticked but not cleared (in the cart): excluded
    await db.insert(schema.listItems).values({
      id: 'gone', list_id: 'hardware', title: 'Removed', notes: null, starred: false, due: null, completed: false, position: 0,
      created_by: null, created_at: 0, updated_at: NOW - DAY, deleted_at: NOW - DAY,
    });
    const out = await suggestions('hardware');
    expect(out).toEqual([
      { title: 'Screws', reason: 'due', detail: 'Every ~week' },
      { title: 'Tape', reason: 'often', detail: 'Bought 3 times' },
      { title: 'Bulbs', reason: 'recent', detail: 'Bought 6 days ago' },
      { title: 'Glue', reason: 'recent', detail: 'Bought about a month ago' },
      // fewer than 6: hardware starters fill in (those not already shown or open)
      ...starterItems('Hardware store').filter((t) => !['Screws', 'Nails'].includes(t)).map((title) => ({ title, reason: 'starter', detail: 'Common for Hardware store' })),
    ]);
  });

  it('merges plural and case spellings and shows the latest spelling; counts one purchase per day', async () => {
    await bought('hardware', 'screw', 20);
    await bought('hardware', 'Screws', 13);
    await bought('hardware', 'SCREWS', 13); // same day: one purchase
    const out = await suggestions('hardware');
    expect(out[0]).toEqual({ title: 'SCREWS', reason: 'often', detail: 'Bought 2 times' });
    expect(out.filter((s) => normalise(s.title) === 'screw')).toHaveLength(1);
  });

  it('puts meal ingredients first on the grocery list, skipping staples, cooked meals and anything open', async () => {
    const base = { source_url: null, source_site: null, photo_key: null, emoji: null, servings: 4, yield_text: null, prep_minutes: null, cook_minutes: null, tags: [], favourite: false, notes: null, heads_up: [], created_by: null, created_at: 1, updated_at: 1 };
    await db.insert(schema.recipes).values([{ ...base, id: 'r-tacos', title: 'Chicken tacos' }, { ...base, id: 'r-soup', title: 'Soup' }, { ...base, id: 'r-far', title: 'Far away' }]);
    await db.insert(schema.ingredients).values([
      { recipe_id: 'r-tacos', position: 0, raw: '500 g chicken thighs', qty: 500, unit: 'g', item: 'chicken thighs' },
      { recipe_id: 'r-tacos', position: 1, raw: '2 tbsp olive oil', qty: 2, unit: 'tbsp', item: 'olive oil' },
      { recipe_id: 'r-tacos', position: 2, raw: '8 tortillas', qty: 8, unit: null, item: 'tortillas' },
      { recipe_id: 'r-soup', position: 0, raw: '1 leek', qty: 1, unit: null, item: 'leek' },
      { recipe_id: 'r-far', position: 0, raw: '1 lamb shank', qty: 1, unit: null, item: 'lamb shank' },
    ]);
    await db.insert(schema.pantryStaples).values({ item: 'olive oil' });
    const entry = (id: string, date: string, recipe: string, cooked: number | null = null) => ({
      id, date, meal: 'dinner' as const, position: 0, recipe_id: recipe, free_text: null, servings: null, cooked_at: cooked, added_by: null,
    });
    await db.insert(schema.mealEntries).values([
      entry('m1', '2026-10-15', 'r-tacos'), // Thu
      entry('m2', '2026-10-13', 'r-soup', 1), // cooked
      entry('m3', '2026-10-19', 'r-tacos'), // later, same recipe: Thu is the first
      entry('m4', '2026-10-19', 'r-far'), // today+7: out of range
    ]);
    await bought('groceries', 'Chicken thighs', 5); // also history: the meal reason wins
    await bought('groceries', 'Milk', 3);
    await open('groceries', 'Tortillas');
    const out = await suggestions('groceries');
    expect(out.slice(0, 2)).toEqual([
      { title: 'Chicken thighs', reason: 'meal', detail: 'For Thu: Chicken tacos' },
      { title: 'Milk', reason: 'recent', detail: 'Bought 3 days ago' },
    ]);
    const titles = out.map((s) => s.title.toLowerCase());
    for (const gone of ['olive oil', 'tortillas', 'leek', 'lamb shank']) expect(titles).not.toContain(gone);
    expect(out.filter((s) => s.reason === 'meal')).toHaveLength(1);

    // the same plan gives another shopping list no meal suggestions
    await bought('costco', 'Paper towels', 3);
    expect((await suggestions('costco')).filter((s) => s.reason === 'meal')).toEqual([]);
  });

  it('fills a fresh Costco list with starters', async () => {
    const out = await suggestions('costco');
    expect(out).toHaveLength(8);
    expect(out[0]).toEqual({ title: 'Paper towels', reason: 'starter', detail: 'Common for Costco' });
    await open('costco', 'Paper towels');
    expect((await suggestions('costco')).map((s) => s.title)).not.toContain('Paper towels');
  });

  it('does not add starters once there are six suggestions', async () => {
    for (let i = 0; i < 6; i++) await bought('costco', `Thing ${i}`, 3 + i);
    expect((await suggestions('costco')).every((s) => s.reason !== 'starter')).toBe(true);
  });

  it('caps at 12', async () => {
    for (let i = 0; i < 20; i++) await bought('hardware', `Thing ${String.fromCharCode(97 + i)}`, 2 + i);
    expect(await suggestions('hardware')).toHaveLength(12);
  });
});
