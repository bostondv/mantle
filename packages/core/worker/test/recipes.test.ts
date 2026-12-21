import { beforeAll, describe, expect, it } from 'vitest';
import type { MealEntry, MealsResponse, Recipe, RecipesResponse } from '@fd/shared';
import { getDb } from '../src/db/index.ts';
import { sweepOrphanPhotos } from '../src/meals/photo.ts';
import { FIXED_NOW } from '../src/providers/index.ts';
import { anonRequest, env, signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import { cookedFromFixture, fixtureRecipes, seedMeals } from './meals-seed.ts';

let as: SignedIn;
beforeAll(async () => {
  await seedMeals();
  as = await signedInRequest('morgan');
});

const list = async (qs = '') => as.json<RecipesResponse>(await as.get(`/api/recipes${qs}`));
const ids = (r: RecipesResponse) => r.recipes.map((x) => x.id);

describe('GET /api/recipes', () => {
  it('needs a session', async () => {
    expect((await anonRequest('/api/recipes')).status).toBe(401);
  });

  it('lists the library with computed fields and tags', async () => {
    const r = await list();
    expect(r.total).toBe(fixtureRecipes.length);
    expect(r.tags).toEqual(expect.arrayContaining(['Weeknight', 'Mexican', 'Vegetarian']));
    expect([...r.tags]).toEqual([...r.tags].sort((a, b) => a.localeCompare(b)));
    const f = r.recipes.find((x) => x.id === 'rcp-fajitas')!;
    const stats = cookedFromFixture('rcp-fajitas');
    expect(f).toMatchObject({ title: 'Sheet-pan chicken fajitas', emoji: '🌮', favourite: true, total_minutes: 35, times_cooked: stats.times, last_cooked: stats.last, is_new: false });
    expect(f.photo_url).toMatch(/^\/api\/recipes\/rcp-fajitas\/photo\?v=\d+$/);
    expect('ingredients' in f).toBe(false);
    const tofu = r.recipes.find((x) => x.id === 'rcp-tofu')!;
    expect(tofu).toMatchObject({ times_cooked: 0, last_cooked: null, is_new: true, photo_url: null });
    expect(r.recipes.find((x) => x.id === 'rcp-chili')).toMatchObject({ total_minutes: 480 });
  });

  it('sorts: recent (newest added first), alpha, and not-had-lately', async () => {
    const recent = (await list('?sort=recent')).recipes;
    expect(recent[0]!.id).toBe('rcp-tofu');
    expect(recent.map((r) => r.created_at)).toEqual(recent.map((r) => r.created_at).sort((a, b) => b - a));
    const alpha = (await list('?sort=alpha')).recipes.map((r) => r.title);
    expect(alpha).toEqual([...alpha].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));

    const lately = (await list('?sort=not-had-lately')).recipes;
    const firstCooked = lately.findIndex((r) => r.last_cooked);
    expect(lately.slice(0, firstCooked).every((r) => r.last_cooked === null)).toBe(true);
    expect(lately[0]!.id).toBe('rcp-tofu'); // never cooked and newest
    const cooked = lately.slice(firstCooked).map((r) => r.last_cooked!);
    expect(cooked).toEqual([...cooked].sort());
  });

  it('filters by favourite, quick, tags (all must match) and limit', async () => {
    const fav = await list('?favourite=1');
    expect(fav.recipes.length).toBeGreaterThan(0);
    expect(fav.recipes.every((r) => r.favourite)).toBe(true);
    const quick = await list('?quick=1');
    expect(quick.recipes.every((r) => r.total_minutes !== null && r.total_minutes <= 30)).toBe(true);
    expect(ids(quick)).toContain('rcp-peanut-noodles');
    expect(ids(quick)).not.toContain('rcp-chili');
    expect(ids(await list('?tags=Weeknight,Pasta'))).toEqual(['rcp-rigatoni']);
    expect((await list('?tags=weeknight')).recipes.length).toBeGreaterThan(2);
    const lim = await list('?limit=3');
    expect(lim.recipes).toHaveLength(3);
    expect(lim.total).toBe(fixtureRecipes.length);
  });

  it('searches title, tag, source site and ingredients', async () => {
    expect(ids(await list('?q=fajita'))).toEqual(['rcp-fajitas']);
    expect(ids(await list('?q=korean'))).toEqual(['rcp-tofu']);
    expect(ids(await list('?q=tokyotable'))).toEqual(['rcp-katsu']);
    expect(ids(await list('?q=gochujang'))).toContain('rcp-tofu');
    expect(ids(await list('?q=vodka'))).toContain('rcp-rigatoni');
    expect((await list('?q=zzzz')).recipes).toEqual([]);
  });

  it('rejects a bad sort', async () => {
    expect((await as.get('/api/recipes?sort=best')).status).toBe(400);
  });
});

describe('GET /api/recipes/:id', () => {
  it('returns ingredients and steps in order, with display quantities', async () => {
    const res = await as.get('/api/recipes/rcp-fajitas');
    expect(res.status).toBe(200);
    const r = await as.json<Recipe>(res);
    expect(r.ingredients[0]).toMatchObject({ raw: '1½ lb chicken thighs, boneless, sliced', qty: 1.5, unit: 'lb', item: 'chicken thighs', note: 'boneless, sliced', qty_text: '1½ lb', unparsed: false });
    expect(r.ingredients.find((i) => i.raw === 'salsa')).toMatchObject({ qty: null, qty_text: null, grp: 'To serve' });
    expect(r.ingredients.map((i) => i.position)).toEqual([...r.ingredients.map((i) => i.position)].sort((a, b) => a - b));
    expect(r.steps.length).toBeGreaterThan(3);
    expect(r.steps[0]!.position).toBe(0);
    expect(r).toMatchObject({ scale: 1, servings: 4 });
  });

  it('scales quantities with ?servings=', async () => {
    const r = await as.json<Recipe>(await as.get('/api/recipes/rcp-fajitas?servings=6'));
    expect(r.scale).toBe(1.5);
    expect(r.ingredients[0]).toMatchObject({ qty: 2.25, qty_text: '2¼ lb' });
    const half = await as.json<Recipe>(await as.get('/api/recipes/rcp-fajitas?servings=2'));
    expect(half.ingredients[0]!.qty_text).toBe('¾ lb');
    expect(half.servings).toBe(4); // the recipe itself is unchanged
  });

  it('404s for an unknown recipe and rejects a bad servings value', async () => {
    expect((await as.get('/api/recipes/rcp-nope')).status).toBe(404);
    expect((await as.get('/api/recipes/rcp-fajitas?servings=0')).status).toBe(400);
  });
});

describe('GET /api/recipes/:id/photo', () => {
  it('streams the R2 photo privately, 404 without one', async () => {
    await env.PHOTOS.put('recipes/rcp-fajitas.webp', new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 87, 69, 66, 80]), { httpMetadata: { contentType: 'image/webp' } });
    const res = await as.get('/api/recipes/rcp-fajitas/photo');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toContain('private');
    expect((await res.arrayBuffer()).byteLength).toBe(12);
    expect((await as.get('/api/recipes/rcp-tofu/photo')).status).toBe(404); // no photo_key
    expect((await as.get('/api/recipes/rcp-rigatoni/photo')).status).toBe(404); // key set, object missing
    expect((await anonRequest('/api/recipes/rcp-fajitas/photo')).status).toBe(401);
  });
});

describe('POST/PATCH/DELETE /api/recipes', () => {
  let id = '';

  it('creates a recipe, parsing ingredient lines given only as raw text', async () => {
    const res = await as.post('/api/recipes', {
      title: '  Family stew ', servings: 6, prep_minutes: 15, cook_minutes: 90, tags: ['Slow', 'slow', 'Winter'], favourite: true, emoji: '🍲',
      ingredients: [
        { raw: '2 lb beef chuck, cubed' },
        { raw: '3 large carrots' },
        { raw: 'a pinch of salt' },
        { raw: '---' },
        { raw: '1 cup stock', qty: 1, unit: 'cups', item: 'Stock' },
      ],
      steps: ['Brown the beef.', { text: 'Simmer 90 minutes.' }],
    });
    expect(res.status).toBe(201);
    const r = await as.json<Recipe>(res);
    id = r.id;
    expect(r).toMatchObject({ title: 'Family stew', servings: 6, tags: ['Slow', 'Winter'], favourite: true, created_by: 'morgan', total_minutes: 105, is_new: true, times_cooked: 0 });
    expect(r.created_at).toBe(FIXED_NOW);
    expect(r.ingredients.map((i) => [i.qty, i.unit, i.item])).toEqual([[2, 'lb', 'beef chuck'], [3, null, 'large carrots'], [1, 'pinch', 'salt'], [null, null, null], [1, 'cup', 'stock']]);
    expect(r.ingredients[3]).toMatchObject({ unparsed: true, raw: '---', qty_text: null });
    expect(r.steps.map((s) => s.text)).toEqual(['Brown the beef.', 'Simmer 90 minutes.']);
    expect(ids(await list('?q=stew'))).toContain(id);
  });

  it('PATCH changes fields and replaces ingredients and steps only when given', async () => {
    const res = await as.patch(`/api/recipes/${id}`, { favourite: false, notes: 'Add less salt', ingredients: [{ raw: '1 onion' }] });
    expect(res.status).toBe(200);
    const r = await as.json<Recipe>(res);
    expect(r).toMatchObject({ favourite: false, notes: 'Add less salt', title: 'Family stew', servings: 6 });
    expect(r.ingredients).toHaveLength(1);
    expect(r.steps).toHaveLength(2);
    expect(r.updated_at).toBe(FIXED_NOW);
    const cleared = await as.json<Recipe>(await as.patch(`/api/recipes/${id}`, { steps: [], notes: null }));
    expect(cleared.steps).toEqual([]);
    expect(cleared.notes).toBeNull();
  });

  it('validates input', async () => {
    expect((await as.post('/api/recipes', {})).status).toBe(400);
    expect((await as.post('/api/recipes', { title: '' })).status).toBe(400);
    expect((await as.post('/api/recipes', { title: 'x', servings: 0 })).status).toBe(400);
    expect((await as.post('/api/recipes', { title: 'x', photo_key: 'display/secret.webp' })).status).toBe(400);
    expect((await as.patch(`/api/recipes/${id}`, { prep_minutes: -1 })).status).toBe(400);
    expect((await as.patch('/api/recipes/rcp-nope', { title: 'x' })).status).toBe(404);
  });

  it('POST /api/recipes/:id/cooked marks today, creating a dinner entry when none is planned', async () => {
    const res = await as.post(`/api/recipes/${id}/cooked`, {});
    expect(res.status).toBe(201);
    const e = await as.json<MealEntry>(res);
    expect(e).toMatchObject({ date: '2026-10-12', meal: 'dinner', recipe_id: id, cooked_at: FIXED_NOW, position: 1 }); // after tonight's fajitas
    expect((await list()).recipes.find((r) => r.id === id)).toMatchObject({ times_cooked: 1, last_cooked: '2026-10-12' });
    // a second tap marks the same entry
    const again = await as.post(`/api/recipes/${id}/cooked`, {});
    expect(again.status).toBe(200);
    expect((await as.json<MealEntry>(again)).id).toBe(e.id);
    // a planned meal on another day is marked in place
    const planned = await as.json<MealEntry>(await as.put('/api/meals/2026-10-25/lunch', { recipe_id: id }));
    const marked = await as.json<MealEntry>(await as.post(`/api/recipes/${id}/cooked`, { date: '2026-10-25' }));
    expect(marked).toMatchObject({ id: planned.id, cooked_at: FIXED_NOW });
    expect((await as.post('/api/recipes/rcp-nope/cooked', {})).status).toBe(404);
  });

  it('DELETE removes the recipe; planned meals keep their title as plain text', async () => {
    const del = await as.del(`/api/recipes/${id}`);
    expect(del.status).toBe(200);
    expect((await as.get(`/api/recipes/${id}`)).status).toBe(404);
    expect((await as.del(`/api/recipes/${id}`)).status).toBe(404);
    const week = (await as.json<MealsResponse>(await as.get('/api/meals?from=2026-10-25&to=2026-10-25'))).entries;
    expect(week[0]).toMatchObject({ recipe_id: null, free_text: 'Family stew', title: 'Family stew' });
    const { results } = await env.DB.prepare('select count(*) as n from ingredients where recipe_id = ?').bind(id).all<{ n: number }>();
    expect(results[0]!.n).toBe(0);
  });
});

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);
async function uploadPhoto(bytes: Uint8Array, name = 'p.png', type = 'image/png') {
  const form = new FormData();
  form.set('photo', new File([bytes], name, { type }));
  const mp = new Response(form);
  return as.fetch('/api/recipes/photo', { method: 'POST', body: await mp.arrayBuffer(), headers: { 'content-type': mp.headers.get('content-type')! } });
}
const upload = async () => (await as.json<{ photo_key: string }>(await uploadPhoto(PNG_BYTES))).photo_key;

describe('recipe device photos', () => {
  it('uploads an image to R2 and refuses non-images', async () => {
    const res = await uploadPhoto(PNG_BYTES);
    expect(res.status).toBe(201);
    const { photo_key } = await as.json<{ photo_key: string }>(res);
    expect(photo_key).toMatch(/^recipes\/[\w-]+\.png$/);
    expect((await env.PHOTOS.head(photo_key))?.httpMetadata?.contentType).toBe('image/png');
    const bad = await uploadPhoto(new TextEncoder().encode('not an image at all'), 'x.png');
    expect(bad.status).toBe(400);
    expect(await as.json(bad)).toEqual({ error: 'not_an_image' });
  });

  it('creates a recipe with an uploaded key and serves it', async () => {
    const key = await upload();
    const res = await as.post('/api/recipes', { title: 'Photo recipe', photo_key: key });
    expect(res.status).toBe(201);
    const r = await as.json<Recipe>(res);
    expect(r.photo_key).toBe(key);
    expect((await as.get(`/api/recipes/${r.id}/photo`)).status).toBe(200);
  });

  it('rejects unknown keys and keys used elsewhere', async () => {
    const unknown = await as.post('/api/recipes', { title: 'x', photo_key: 'recipes/nope.png' });
    expect(unknown.status).toBe(400);
    expect(await as.json(unknown)).toEqual({ error: 'photo_not_found' });
    const key = await upload();
    await as.post('/api/recipes', { title: 'Owner', photo_key: key });
    const used = await as.post('/api/recipes', { title: 'Thief', photo_key: key });
    expect(used.status).toBe(400);
    expect(await as.json(used)).toEqual({ error: 'photo_in_use' });
  });

  it('PATCH swaps the photo (deleting the old object) and null removes it', async () => {
    const a = await upload();
    const r = await as.json<Recipe>(await as.post('/api/recipes', { title: 'Swap', photo_key: a }));
    // keeping the same key is fine
    expect((await as.patch(`/api/recipes/${r.id}`, { photo_key: a })).status).toBe(200);
    expect(await env.PHOTOS.head(a)).not.toBeNull();
    const b = await upload();
    expect((await as.patch(`/api/recipes/${r.id}`, { photo_key: b })).status).toBe(200);
    expect(await env.PHOTOS.head(a)).toBeNull();
    expect(await env.PHOTOS.head(b)).not.toBeNull();
    const cleared = await as.json<Recipe>(await as.patch(`/api/recipes/${r.id}`, { photo_key: null }));
    expect(cleared.photo_key).toBeNull();
    expect(await env.PHOTOS.head(b)).toBeNull();
  });

  it('sweeps old uploads nothing refers to, and keeps recipe and draft photos', async () => {
    const kept = await upload();
    await as.post('/api/recipes', { title: 'Kept photo', photo_key: kept });
    const draftKept = await upload();
    await as.post('/api/drafts', {
      draft: { title: 'Kept draft photo', servings: null, prep_minutes: null, cook_minutes: null, tags: [], ingredients: [], steps: [], photo_key: draftKept },
    });
    const orphan = await upload();
    const later = Date.now() + 3 * 24 * 60 * 60 * 1000;
    expect(await sweepOrphanPhotos(getDb(env.DB), env.PHOTOS, later)).toBeGreaterThanOrEqual(1);
    expect(await env.PHOTOS.head(orphan)).toBeNull();
    expect(await env.PHOTOS.head(kept)).not.toBeNull();
    expect(await env.PHOTOS.head(draftKept)).not.toBeNull();
  });
});
