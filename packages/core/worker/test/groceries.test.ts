import { beforeAll, describe, expect, it } from 'vitest';
import type { GroceryAddResponse, GroceryPreviewResponse, PantryResponse } from '@fd/shared';
import { getDb } from '../src/db/index.ts';
import { listItems, lists } from '../src/db/schema.ts';
import { anonRequest, env, signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import { seedMeals } from './meals-seed.ts';
import { resetLists } from './lists-seed.ts';

let as: SignedIn;
const db = () => getDb(env.DB);
/** An item on the household's grocery list (the app list 'groceries', which starts empty). */
const task = (id: string, title: string, completed = false) =>
  db().insert(listItems).values({ id, list_id: 'groceries', title, notes: null, completed, position: 0, created_by: null, created_at: 0, updated_at: 0, deleted_at: null });

beforeAll(async () => {
  await seedMeals();
  await resetLists();
  await db().insert(lists).values({ id: 'groceries', title: 'Groceries', kind: 'shopping', color: null, emoji: null, position: 0, created_by: null, created_at: 0, archived_at: null });
  as = await signedInRequest('morgan');
});

const preview = async (body: unknown) => {
  const res = await as.post('/api/groceries/preview', body);
  expect(res.status).toBe(200);
  return as.json<GroceryPreviewResponse>(res);
};
const line = (p: GroceryPreviewResponse, item: string) => p.lines.find((l) => l.item === item)!;

describe('GET/PUT /api/pantry', () => {
  it('lists the seeded staples, sorted', async () => {
    expect((await anonRequest('/api/pantry')).status).toBe(401);
    const { items } = await as.json<PantryResponse>(await as.get('/api/pantry'));
    expect(items).toEqual(expect.arrayContaining(['salt', 'olive oil', 'soy sauce', 'black pepper', 'smoked paprika', 'baking soda', 'maple syrup', 'butter', 'milk', 'oil', 'vinegar']));
    expect(items).not.toEqual(expect.arrayContaining(['pasta', 'rice', 'garlic', 'onion']));
    expect(items).toEqual([...items].sort((a, b) => a.localeCompare(b)));
  });

  it('replaces the whole list, lowercasing and de-duplicating, and handles long lists', async () => {
    const put = await as.put('/api/pantry', { items: ['  Salt ', 'salt', 'Olive  Oil', '', 'Soy sauce', 'Cumin'] });
    expect(await put.json()).toEqual({ items: ['cumin', 'olive oil', 'salt', 'soy sauce'] });
    expect((await as.json<PantryResponse>(await as.get('/api/pantry'))).items).toEqual(['cumin', 'olive oil', 'salt', 'soy sauce']);
    const many = Array.from({ length: 250 }, (_, i) => `item ${i}`);
    expect((await as.json<PantryResponse>(await as.put('/api/pantry', { items: many }))).items).toHaveLength(250);
    expect((await as.json<PantryResponse>(await as.put('/api/pantry', { items: ['salt', 'olive oil', 'cumin', 'chili powder', 'smoked paprika'] }))).items).toHaveLength(5);
    expect((await as.put('/api/pantry', { items: 'salt' })).status).toBe(400);
    expect((await as.put('/api/pantry', {})).status).toBe(400);
  });
});

describe('POST /api/groceries/preview (one recipe)', () => {
  it('combines lines with pantry and on-list flags, and starts pantry and listed items unticked', async () => {
    await task('t-limes', 'Limes ×3');
    await task('t-cream', 'Heavy cream', true); // ticked: on the list, in the cart
    const p = await preview({ recipe_id: 'rcp-fajitas' });
    expect(p.list_id).toBe('groceries');
    expect(p.meals).toEqual([]);
    expect(line(p, 'chicken thighs')).toMatchObject({ title: 'Chicken thighs 1½ lb', qty_text: '1½ lb', qty: 1.5, unit: 'lb', for: ['Sheet-pan chicken fajitas'], checked: true, pantry: false, on_list: false });
    expect(line(p, 'bell peppers')).toMatchObject({ title: 'Bell peppers ×3', qty: 3, unit: null });
    expect(line(p, 'red onion')).toMatchObject({ title: 'Red onion ×1' });
    expect(line(p, 'small flour tortillas').title).toBe('Small flour tortillas ×8');
    expect(line(p, 'sour cream')).toMatchObject({ title: 'Sour cream', qty: null, qty_text: null, checked: true, on_list: false }); // "Heavy cream" is not sour cream
    expect(line(p, 'lime')).toMatchObject({ title: 'Lime ×1', on_list: true, on_list_as: 'Limes ×3', in_cart: false, checked: false, pantry: false });
    for (const staple of ['olive oil', 'chili powder', 'ground cumin', 'smoked paprika']) {
      expect(line(p, staple), staple).toMatchObject({ pantry: true, checked: false });
    }
    expect(line(p, 'olive oil')!.title).toBe('Olive oil 1 bottle');
    expect(line(p, 'salt')).toBeUndefined(); // hidden basics are never listed
  });

  it('scales to the requested servings', async () => {
    const p = await preview({ recipe_id: 'rcp-fajitas', servings: 8 });
    expect(line(p, 'chicken thighs')).toMatchObject({ title: 'Chicken thighs 3 lb', qty: 3 });
    expect(line(p, 'bell peppers').qty).toBe(6);
    expect(line(p, 'lime').title).toBe('Limes ×2'); // 1 lime for 4, doubled; the quantity already on the list is not merged
  });

  it('404s for an unknown recipe, 400s unless exactly one of recipe_id or week', async () => {
    expect((await as.post('/api/groceries/preview', { recipe_id: 'rcp-nope' })).status).toBe(404);
    expect((await as.post('/api/groceries/preview', {})).status).toBe(400);
    expect((await as.post('/api/groceries/preview', { recipe_id: 'rcp-fajitas', week: '2026-10-12' })).status).toBe(400);
    expect((await as.post('/api/groceries/preview', { recipe_id: 'rcp-fajitas', servings: 0 })).status).toBe(400);
    expect((await anonRequest('/api/groceries/preview', { method: 'POST', body: '{}' })).status).toBe(401);
  });
});

describe('POST /api/groceries/preview (week)', () => {
  it('lists the planned recipes and combines their ingredients across meals', async () => {
    const p = await preview({ week: '2026-10-12' });
    const titles = p.meals.map((m) => m.title);
    expect(titles).toEqual(expect.arrayContaining(['Sheet-pan chicken fajitas', 'Rigatoni alla vodka', 'Slow-cooker chili', 'Miso-glazed salmon']));
    expect(p.meals.every((m) => m.included)).toBe(true);
    const rig = p.meals.find((m) => m.recipe_id === 'rcp-rigatoni')!;
    expect(rig).toMatchObject({ entry_id: 'me-2026-10-13-dinner', date: '2026-10-13', meal: 'dinner', servings: 3, emoji: '🍝' });
    // free-text meals such as "Turkey wraps" never appear
    expect(titles).not.toContain('Turkey wraps');

    const onions = line(p, 'onion');
    expect(onions.for.length).toBeGreaterThanOrEqual(2);
    expect(Number.isInteger(onions.qty)).toBe(true); // whole items round up
    expect(onions.title).toBe(`Onions ×${onions.qty}`);
    // rigatoni planned for 3 (recipe serves 4): 1 lb -> 3/4 lb
    expect(line(p, 'rigatoni')).toMatchObject({ qty: 0.75, unit: 'lb', for: ['Rigatoni alla vodka'] });
  });

  it('turns meals off with excluded_entry_ids (or the `exclude` alias) and does not mix in their lines', async () => {
    const all = await preview({ week: '2026-10-14' }); // any day of the week works
    const off = await preview({ week: '2026-10-12', excluded_entry_ids: ['me-2026-10-13-dinner'] });
    expect(off.meals.find((m) => m.entry_id === 'me-2026-10-13-dinner')).toMatchObject({ included: false });
    expect(off.meals).toHaveLength(all.meals.length);
    expect(line(off, 'rigatoni')).toBeUndefined();
    expect(line(all, 'rigatoni')).toBeDefined();
    const alias = await preview({ week: '2026-10-12', exclude: ['me-2026-10-13-dinner'] });
    expect(alias.lines.map((l) => l.key)).toEqual(off.lines.map((l) => l.key));
    expect(off.lines.length).toBeLessThan(all.lines.length);
  });

  it('is empty for a week with nothing planned', async () => {
    expect(await preview({ week: '2027-01-04' })).toMatchObject({ lines: [], meals: [] });
  });
});

describe('POST /api/groceries/add', () => {
  it('adds each line as a task with a "For:" note and skips duplicates', async () => {
    const res = await as.post('/api/groceries/add', {
      lines: [{ title: 'Onions ×3', for: ['Fajitas', 'Chili'] }, { title: 'Flour 500 g', for: [] }, { title: 'onions ×3', for: ['Chili'] }],
    });
    expect(res.status).toBe(200);
    expect(await as.json<GroceryAddResponse>(res)).toEqual({ added: 2, skipped: 1 });
    const rows = (await db().select().from(listItems).all()).filter((t) => t.list_id === 'groceries');
    expect(rows.find((t) => t.title === 'Onions ×3')).toMatchObject({ notes: 'For: Fajitas, Chili', completed: false });
    expect(rows.find((t) => t.title === 'Flour 500 g')?.notes).toBeNull();
  });

  it('then the preview sees them as already on the list', async () => {
    const p = await preview({ recipe_id: 'rcp-chili' });
    expect(line(p, 'onion')).toMatchObject({ on_list: true, checked: false });
  });

  it('skips lines the list already has (loosely), unless keep is set', async () => {
    await task('t-cheddar', 'Old cheddar');
    await task('t-ticked-yogurt', 'Yogurt', true);
    const res = await as.post('/api/groceries/add', {
      lines: [{ title: 'Cheddar 250 g', for: ['Chili'] }, { title: 'Sour cream', for: [] }, { title: 'Onions ×5', for: [] }, { title: 'Yogurt', for: [] }, { title: 'Cheddar 100 g', keep: true, for: [] }],
    });
    expect(await as.json<GroceryAddResponse>(res)).toEqual({ added: 3, skipped: 2 });
    const titles = (await db().select().from(listItems).all()).filter((t) => t.list_id === 'groceries').map((t) => t.title);
    expect(titles).toEqual(expect.arrayContaining(['Sour cream', 'Cheddar 100 g', 'Yogurt']));
    expect(titles).not.toContain('Cheddar 250 g');
    expect(titles.filter((t) => t.startsWith('Onions'))).toEqual(['Onions ×3']);
  });

  it('validates the body', async () => {
    expect((await as.post('/api/groceries/add', {})).status).toBe(400);
    expect((await as.post('/api/groceries/add', { lines: [] })).status).toBe(400);
    expect((await as.post('/api/groceries/add', { lines: [{ title: '  ', for: [] }] })).status).toBe(400);
    expect((await anonRequest('/api/groceries/add', { method: 'POST', body: '{"lines":[]}' })).status).toBe(401);
  });
});
