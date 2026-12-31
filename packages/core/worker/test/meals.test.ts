import { beforeAll, describe, expect, it } from 'vitest';
import type { DeleteMealResponse, MealEntry, MealsResponse, MoveMealResponse, RecipesResponse } from '@fd/shared';
import { FIXED_NOW } from '../src/providers/index.ts';
import { anonRequest, frameSignedIn, kidSignedIn, signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import { cookedFromFixture, seedMeals } from './meals-seed.ts';

let as: SignedIn;
beforeAll(async () => {
  await seedMeals();
  as = await signedInRequest('morgan');
});

const week = async (from = '2026-10-12', to = '2026-10-18') =>
  (await as.json<MealsResponse>(await as.get(`/api/meals?from=${from}&to=${to}`))).entries;

describe('GET /api/meals', () => {
  it('needs a session', async () => {
    expect((await anonRequest('/api/meals?from=2026-10-12')).status).toBe(401);
  });

  it('returns the week in day, meal and position order with recipe details', async () => {
    const res = await as.get('/api/meals?from=2026-10-12&to=2026-10-18');
    expect(res.status).toBe(200);
    const body = await as.json<MealsResponse>(res);
    expect(body).toMatchObject({ from: '2026-10-12', to: '2026-10-18' });
    const keys = body.entries.map((e) => `${e.date}${['breakfast', 'lunch', 'dinner'].indexOf(e.meal)}${e.position}`);
    expect(keys).toEqual([...keys].sort());
    const tonight = body.entries.find((e) => e.id === 'me-2026-10-12-dinner')!;
    expect(tonight).toMatchObject({
      recipe_id: 'rcp-fajitas', title: 'Sheet-pan chicken fajitas', emoji: '🌮', servings: 4, recipe_servings: 4, total_minutes: 35,
      free_text: null, cooked_at: null, favourite: true,
    });
    expect(tonight.photo_url).toMatch(/^\/api\/recipes\/rcp-fajitas\/photo\?v=\d+$/);
    expect(tonight.tags).toContain('Mexican');
    const wraps = body.entries.find((e) => e.id === 'me-2026-10-12-lunch')!;
    expect(wraps).toMatchObject({ recipe_id: null, free_text: 'Turkey wraps', title: 'Turkey wraps', photo_url: null, emoji: null, total_minutes: null });
    expect(body.entries.every((e) => e.date >= '2026-10-12' && e.date <= '2026-10-18')).toBe(true);
  });

  it('defaults `to` to six days after `from` and rejects bad ranges', async () => {
    expect((await as.json<MealsResponse>(await as.get('/api/meals?from=2026-10-12'))).to).toBe('2026-10-18');
    expect((await as.get('/api/meals?from=2026-10-12&to=2026-10-01')).status).toBe(400);
    expect((await as.get('/api/meals?from=2026-10-12&to=2027-12-31')).status).toBe(400);
    expect((await as.get('/api/meals')).status).toBe(400);
    expect((await as.get('/api/meals?from=nope')).status).toBe(400);
  });

  it('includes free-text dinners such as "Eat out" in earlier ranges', async () => {
    const e = (await week('2026-10-10', '2026-10-11')).filter((x) => x.meal === 'dinner');
    expect(e.map((x) => x.title)).toEqual(['Eat out', 'Thanksgiving dinner']);
  });
});

describe('PUT/DELETE /api/meals/:date/:meal', () => {
  const slot = '/api/meals/2026-10-20/dinner';

  it('sets free text in an empty slot (201), then replaces it with a recipe (200)', async () => {
    const created = await as.put(slot, { free_text: 'Leftovers' });
    expect(created.status).toBe(201);
    const e = await as.json<MealEntry>(created);
    expect(e).toMatchObject({ date: '2026-10-20', meal: 'dinner', position: 0, free_text: 'Leftovers', title: 'Leftovers', recipe_id: null, added_by: 'morgan' });

    const replaced = await as.put(slot, { recipe_id: 'rcp-tofu', servings: 3 });
    expect(replaced.status).toBe(200);
    const r = await as.json<MealEntry>(replaced);
    expect(r).toMatchObject({ id: e.id, recipe_id: 'rcp-tofu', free_text: null, servings: 3, title: 'Crispy gochujang tofu', emoji: '🍚' });
    expect((await week('2026-10-20', '2026-10-20')).filter((x) => x.meal === 'dinner')).toHaveLength(1);
  });

  it('supports several dishes: position, append, and clearing one', async () => {
    const s = '/api/meals/2026-10-21/dinner';
    await as.put(s, { recipe_id: 'rcp-salmon' });
    const second = await as.json<MealEntry>(await as.put(s, { free_text: 'Rice', position: 1 }));
    expect(second.position).toBe(1);
    const third = await as.json<MealEntry>(await as.put(s, { free_text: 'Salad', append: true }));
    expect(third.position).toBe(2);
    expect((await week('2026-10-21', '2026-10-21')).map((e) => e.title)).toEqual(['Miso-glazed salmon', 'Rice', 'Salad']);

    const del = await as.json<DeleteMealResponse>(await as.del(`${s}?position=1`));
    expect(del.deleted).toBe(1);
    expect((await week('2026-10-21', '2026-10-21')).map((e) => e.title)).toEqual(['Miso-glazed salmon', 'Salad']);
    expect((await as.json<DeleteMealResponse>(await as.del(s))).deleted).toBe(2);
    expect(await week('2026-10-21', '2026-10-21')).toEqual([]);
    expect((await as.json<DeleteMealResponse>(await as.del(s))).deleted).toBe(0);
  });

  it('keeps the cooked mark when the same dish is set again, clears it for a new dish', async () => {
    const s = '/api/meals/2026-10-22/lunch';
    const e = await as.json<MealEntry>(await as.put(s, { recipe_id: 'rcp-oats' }));
    await as.post(`/api/meals/${e.id}/cooked`, {});
    expect((await as.json<MealEntry>(await as.put(s, { recipe_id: 'rcp-oats', servings: 2 }))).cooked_at).toBe(FIXED_NOW);
    expect((await as.json<MealEntry>(await as.put(s, { free_text: 'Skipped' }))).cooked_at).toBeNull();
  });

  it('validates the body, the date and the meal', async () => {
    expect((await as.put(slot, {})).status).toBe(400);
    expect((await as.put(slot, { recipe_id: 'rcp-tofu', free_text: 'x' })).status).toBe(400);
    expect((await as.put(slot, { free_text: '   ' })).status).toBe(400);
    expect((await as.put(slot, { free_text: 'x', servings: 0 })).status).toBe(400);
    expect((await as.put('/api/meals/2026-13-45/dinner', { free_text: 'x' })).status).toBe(400);
    expect((await as.put('/api/meals/2026-10-20/brunch', { free_text: 'x' })).status).toBe(400);
    expect((await as.put(slot, { recipe_id: 'rcp-nope' })).status).toBe(404);
  });
});

describe('cooked and servings', () => {
  it('POST /api/meals/:id/cooked marks the entry and feeds last cooked / times cooked', async () => {
    const before = cookedFromFixture('rcp-fajitas');
    const res = await as.post('/api/meals/me-2026-10-12-dinner/cooked', {});
    expect(res.status).toBe(200);
    expect((await as.json<MealEntry>(res)).cooked_at).toBe(FIXED_NOW);
    const list = await as.json<RecipesResponse>(await as.get('/api/recipes'));
    const f = list.recipes.find((r) => r.id === 'rcp-fajitas')!;
    expect(f).toMatchObject({ times_cooked: before.times + 1, last_cooked: '2026-10-12', is_new: false });

    const undone = await as.json<MealEntry>(await as.post('/api/meals/me-2026-10-12-dinner/cooked', { cooked: false }));
    expect(undone.cooked_at).toBeNull();
    const again = await as.json<RecipesResponse>(await as.get('/api/recipes'));
    expect(again.recipes.find((r) => r.id === 'rcp-fajitas')).toMatchObject({ times_cooked: before.times, last_cooked: before.last });
  });

  it('404s for an unknown entry', async () => {
    expect((await as.post('/api/meals/nope/cooked', {})).status).toBe(404);
    expect((await as.patch('/api/meals/nope', { servings: 2 })).status).toBe(404);
  });

  it('PATCH /api/meals/:id changes the servings', async () => {
    const e = await as.json<MealEntry>(await as.patch('/api/meals/me-2026-10-13-dinner', { servings: 5 }));
    expect(e).toMatchObject({ id: 'me-2026-10-13-dinner', servings: 5, recipe_id: 'rcp-rigatoni' });
    expect((await as.patch('/api/meals/me-2026-10-13-dinner', { servings: 0 })).status).toBe(400);
  });
});

const read = async <T = unknown>(me: SignedIn, url: string) => (await (await me.get(url)).json()) as T;

describe('the "other" slot and notes on a planned meal', () => {
  it('plans an "other" dish on a day, listed after the meals', async () => {
    const me = await signedInRequest();
    const date = '2026-12-07';
    expect((await me.put(`/api/meals/${date}/other`, { free_text: 'Bake banana bread' })).status).toBe(201);
    expect((await me.put(`/api/meals/${date}/dinner`, { free_text: 'Tacos' })).status).toBe(201);
    const res = await read<MealsResponse>(me, `/api/meals?from=${date}&to=${date}`);
    expect(res.entries.map((e) => [e.meal, e.title])).toEqual([['dinner', 'Tacos'], ['other', 'Bake banana bread']]);
  });

  it('adds, edits and removes a note, keeping the recipe link and the saved recipe', async () => {
    const me = await signedInRequest();
    const date = '2026-12-08';
    const recipe = (await read<RecipesResponse>(me, '/api/recipes?limit=1')).recipes[0]!;
    const before = await read(me, `/api/recipes/${recipe.id}`);
    const added = (await (await me.put(`/api/meals/${date}/dinner`, { recipe_id: recipe.id })).json()) as MealEntry;
    expect(added.note).toBeNull();
    const patch = async (note: string | null) => (await (await me.patch(`/api/meals/${added.id}`, { note })).json()) as MealEntry;
    expect(await patch('  potatoes and green beans ')).toMatchObject({ note: 'potatoes and green beans', recipe_id: recipe.id });
    expect(await patch('mash instead')).toMatchObject({ note: 'mash instead', recipe_id: recipe.id });
    const day = await read<MealsResponse>(me, `/api/meals?from=${date}&to=${date}`);
    expect(day.entries).toEqual([expect.objectContaining({ id: added.id, note: 'mash instead' })]);
    expect(await patch('   ')).toMatchObject({ note: null, recipe_id: recipe.id });
    expect(await read(me, `/api/recipes/${recipe.id}`)).toEqual(before);
  });

  it('keeps the note when the same dish is set again or sent along, drops it for a different dish', async () => {
    const me = await signedInRequest();
    const url = '/api/meals/2026-12-09/dinner';
    const put = async (body: unknown) => (await (await me.put(url, body)).json()) as MealEntry;
    expect(await put({ free_text: 'Roast beef', note: 'potatoes' })).toMatchObject({ note: 'potatoes' });
    expect(await put({ free_text: 'Roast beef' })).toMatchObject({ note: 'potatoes' });
    expect(await put({ free_text: 'Roast beef and gravy', note: 'potatoes' })).toMatchObject({ note: 'potatoes' });
    expect(await put({ free_text: 'Pizza' })).toMatchObject({ note: null });
  });

  it('rejects an empty patch and an over-long note', async () => {
    const me = await signedInRequest();
    const added = (await (await me.put('/api/meals/2026-12-10/dinner', { free_text: 'Soup' })).json()) as MealEntry;
    expect((await me.patch(`/api/meals/${added.id}`, {})).status).toBe(400);
    expect((await me.patch(`/api/meals/${added.id}`, { note: 'x'.repeat(501) })).status).toBe(400);
  });
});

describe('"Who\'s adding?" on a meal', () => {
  it('a frame records the member named at its screen, else the frame itself', async () => {
    const kiosk = await frameSignedIn('Kitchen frame');
    const slot = '/api/meals/2026-12-01/dinner';
    const named = await kiosk.json<MealEntry>(await kiosk.put(slot, { free_text: 'Soup', added_by: 'jamie' }));
    expect(named).toMatchObject({ added_by: 'jamie' });
    const replaced = await kiosk.json<MealEntry>(await kiosk.put(slot, { free_text: 'Bread', added_by: 'felix' }));
    expect(replaced).toMatchObject({ id: named.id, added_by: 'felix' });
    const unnamed = await kiosk.json<MealEntry>(await kiosk.put(slot, { free_text: 'Rice' }));
    expect(unnamed).toMatchObject({ added_by: 'Kitchen frame' });
  });

  it('a phone always records its signed-in member, ignoring added_by', async () => {
    const slot = '/api/meals/2026-12-02/dinner';
    const e = await as.json<MealEntry>(await as.put(slot, { free_text: 'Pasta', added_by: 'jamie' }));
    expect(e).toMatchObject({ added_by: 'morgan' });
  });

  it('rejects an added_by that is not a household member', async () => {
    const kiosk = await frameSignedIn();
    expect((await kiosk.put('/api/meals/2026-12-03/dinner', { free_text: 'x', added_by: 'nobody' })).status).toBe(400);
  });
});

describe('moving a dish', () => {
  it('a PUT to another slot is a separate entry until the caller deletes the original position', async () => {
    const from = '/api/meals/2026-12-04/dinner';
    const to = '/api/meals/2026-12-05/lunch';
    await as.put(from, { free_text: 'Tacos' });
    await as.put(to, { free_text: 'Tacos' });
    expect((await week('2026-12-04', '2026-12-05')).map((e) => `${e.date} ${e.meal}`)).toEqual(['2026-12-04 dinner', '2026-12-05 lunch']);
    expect((await as.json<DeleteMealResponse>(await as.del(`${from}?position=0`))).deleted).toBe(1);
    expect((await week('2026-12-04', '2026-12-05')).map((e) => `${e.date} ${e.meal}`)).toEqual(['2026-12-05 lunch']);
  });
});

describe('POST /api/meals/move', () => {
  const at = (d: string, meal: string) => `/api/meals/${d}/${meal}`;
  const spot = (date: string, meal: string, position = 0) => ({ date, meal, position });
  const titles = async (d: string, meal: string) => (await week(d, d)).filter((e) => e.meal === meal).map((e) => `${e.position}:${e.title}`);

  it('moves a dish to an empty slot and Undo (the mirror call) puts it back', async () => {
    await as.put(at('2026-11-10', 'dinner'), { free_text: 'Chili' });
    const res = await as.post('/api/meals/move', { from: spot('2026-11-10', 'dinner'), to: { date: '2026-11-11', meal: 'dinner' }, mode: 'move' });
    expect(res.status).toBe(200);
    const body = await as.json<MoveMealResponse>(res);
    expect(body).toMatchObject({ mode: 'move', other: null, entry: { date: '2026-11-11', meal: 'dinner', position: 0, title: 'Chili' } });
    expect(await titles('2026-11-10', 'dinner')).toEqual([]);
    expect(await titles('2026-11-11', 'dinner')).toEqual(['0:Chili']);
    const undo = await as.json<MoveMealResponse>(
      await as.post('/api/meals/move', { from: spot('2026-11-11', 'dinner', body.entry.position), to: { date: '2026-11-10', meal: 'dinner', position: 0 }, mode: 'move' }),
    );
    expect(undo.entry.id).toBe(body.entry.id);
    expect(await titles('2026-11-10', 'dinner')).toEqual(['0:Chili']);
    expect(await titles('2026-11-11', 'dinner')).toEqual([]);
  });

  it('a retried move (same from.id) is a noop and never moves a different dish', async () => {
    await as.put(at('2026-11-20', 'dinner'), { free_text: 'Pasta' });
    await as.put(at('2026-11-20', 'dinner'), { free_text: 'Salad', append: true });
    const [pasta] = (await week('2026-11-20', '2026-11-20')).filter((e) => e.meal === 'dinner');
    const req = { from: { ...spot('2026-11-20', 'dinner'), id: pasta!.id }, to: { date: '2026-11-21', meal: 'dinner' }, mode: 'move' };
    expect((await as.json<MoveMealResponse>(await as.post('/api/meals/move', req))).mode).toBe('move');
    const again = await as.json<MoveMealResponse>(await as.post('/api/meals/move', req));
    expect(again).toMatchObject({ mode: 'noop', entry: { id: pasta!.id, date: '2026-11-21' } });
    expect(await titles('2026-11-20', 'dinner')).toEqual(['0:Salad']);
    expect(await titles('2026-11-21', 'dinner')).toEqual(['0:Pasta']);
  });

  it('swaps with the first dish of a filled slot, and a second swap undoes it; cooked marks travel with the dish', async () => {
    await as.put(at('2026-11-12', 'dinner'), { recipe_id: 'rcp-tofu' });
    await as.put(at('2026-11-13', 'lunch'), { free_text: 'Soup' });
    await as.post(`/api/meals/${(await week('2026-11-12', '2026-11-12'))[0]!.id}/cooked`, {});
    const res = await as.json<MoveMealResponse>(await as.post('/api/meals/move', { from: spot('2026-11-12', 'dinner'), to: { date: '2026-11-13', meal: 'lunch' }, mode: 'swap' }));
    expect(res.mode).toBe('swap');
    expect(res.entry).toMatchObject({ date: '2026-11-13', meal: 'lunch', title: 'Crispy gochujang tofu' });
    expect(res.entry.cooked_at).toBe(FIXED_NOW);
    expect(res.other).toMatchObject({ date: '2026-11-12', meal: 'dinner', title: 'Soup' });
    expect(await titles('2026-11-12', 'dinner')).toEqual(['0:Soup']);
    expect(await titles('2026-11-13', 'lunch')).toEqual(['0:Crispy gochujang tofu']);
    await as.post('/api/meals/move', { from: spot('2026-11-13', 'lunch'), to: { date: '2026-11-12', meal: 'dinner' }, mode: 'swap' });
    expect(await titles('2026-11-12', 'dinner')).toEqual(['0:Crispy gochujang tofu']);
    expect(await titles('2026-11-13', 'lunch')).toEqual(['0:Soup']);
  });

  it('a swap into an empty slot is a move; the same slot or position is a noop', async () => {
    await as.put(at('2026-11-14', 'dinner'), { free_text: 'Pizza' });
    const swapped = await as.json<MoveMealResponse>(await as.post('/api/meals/move', { from: spot('2026-11-14', 'dinner'), to: { date: '2026-11-15', meal: 'dinner' }, mode: 'swap' }));
    expect(swapped.mode).toBe('move');
    expect(await titles('2026-11-14', 'dinner')).toEqual([]);
    for (const mode of ['move', 'swap'] as const) {
      const same = await as.json<MoveMealResponse>(await as.post('/api/meals/move', { from: spot('2026-11-15', 'dinner'), to: { date: '2026-11-15', meal: 'dinner' }, mode }));
      expect(same.mode).toBe('noop');
    }
    expect(await titles('2026-11-15', 'dinner')).toEqual(['0:Pizza']);
  });

  it('keeps positions dense in a multi-dish slot: moving the middle dish out, and one into the middle', async () => {
    const s = at('2026-11-16', 'dinner');
    await as.put(s, { free_text: 'A' });
    await as.put(s, { free_text: 'B', append: true });
    await as.put(s, { free_text: 'C', append: true });
    await as.put(at('2026-11-17', 'dinner'), { free_text: 'X' });
    await as.put(at('2026-11-17', 'dinner'), { free_text: 'Y', append: true });
    const out = await as.json<MoveMealResponse>(await as.post('/api/meals/move', { from: spot('2026-11-16', 'dinner', 1), to: { date: '2026-11-17', meal: 'dinner' }, mode: 'move' }));
    expect(out.entry.position).toBe(2);
    expect(await titles('2026-11-16', 'dinner')).toEqual(['0:A', '1:C']);
    expect(await titles('2026-11-17', 'dinner')).toEqual(['0:X', '1:Y', '2:B']);
    // Undo: back to where it was (position 1 of the first slot)
    await as.post('/api/meals/move', { from: spot('2026-11-17', 'dinner', 2), to: { date: '2026-11-16', meal: 'dinner', position: 1 }, mode: 'move' });
    expect(await titles('2026-11-16', 'dinner')).toEqual(['0:A', '1:B', '2:C']);
    expect(await titles('2026-11-17', 'dinner')).toEqual(['0:X', '1:Y']);
    // swap with the first dish of a multi-dish slot leaves the others alone
    await as.post('/api/meals/move', { from: spot('2026-11-16', 'dinner', 2), to: { date: '2026-11-17', meal: 'dinner' }, mode: 'swap' });
    expect(await titles('2026-11-16', 'dinner')).toEqual(['0:A', '1:B', '2:X']);
    expect(await titles('2026-11-17', 'dinner')).toEqual(['0:C', '1:Y']);
  });

  it('validates the body and 404s for a missing source', async () => {
    const ok = { from: spot('2026-11-10', 'dinner'), to: { date: '2026-11-11', meal: 'dinner' }, mode: 'move' };
    expect((await as.post('/api/meals/move', { ...ok, mode: 'copy' })).status).toBe(400);
    expect((await as.post('/api/meals/move', { ...ok, to: { date: '2026-13-45', meal: 'dinner' } })).status).toBe(400);
    expect((await as.post('/api/meals/move', { ...ok, to: { date: '2026-11-11', meal: 'brunch' } })).status).toBe(400);
    expect((await as.post('/api/meals/move', { ...ok, from: { date: '2026-11-10', meal: 'dinner' } })).status).toBe(400);
    expect((await as.post('/api/meals/move', {})).status).toBe(400);
    expect((await as.post('/api/meals/move', { ...ok, from: spot('2030-01-01', 'dinner') })).status).toBe(404);
  });

  it('needs a session; a frame and a kid can move dishes like they can set them', async () => {
    expect((await anonRequest('/api/meals/move', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' }, body: '{}' })).status).toBe(401);
    await as.put(at('2026-11-20', 'dinner'), { free_text: 'Stew' });
    const kiosk = await frameSignedIn();
    expect((await kiosk.post('/api/meals/move', { from: spot('2026-11-20', 'dinner'), to: { date: '2026-11-21', meal: 'dinner' }, mode: 'move' })).status).toBe(200);
    const kid = await kidSignedIn('nora');
    expect((await kid.post('/api/meals/move', { from: spot('2026-11-21', 'dinner'), to: { date: '2026-11-20', meal: 'dinner' }, mode: 'move' })).status).toBe(200);
  });
});
