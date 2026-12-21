import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Draft, DraftsResponse, Recipe } from '@fd/shared';
import { copyImageToR2 } from '../src/meals/photo.ts';
import { anonRequest, env, signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import captionFx from '../../../../fixtures/captions/index.json';

let as: SignedIn;
beforeAll(async () => {
  as = await signedInRequest('jamie');
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3]);

function multipart(file: Uint8Array | null, name = 'recipe.png', type = 'image/png') {
  const boundary = '----fdtest';
  const head = file ? `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n` : '';
  const tail = file ? `\r\n--${boundary}--\r\n` : `--${boundary}--\r\n`;
  const enc = new TextEncoder();
  const parts = [enc.encode(head), file ?? new Uint8Array(), enc.encode(tail)];
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    body.set(p, o);
    o += p.length;
  }
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

describe('POST /api/import/url (fixtures/pages)', () => {
  let chili: Draft;

  it('needs a session', async () => {
    expect((await anonRequest('/api/import/url', { method: 'POST', body: JSON.stringify({ url: 'https://x.example/' }) })).status).toBe(401);
  });

  it('reads the @graph Recipe from the chili page into a draft', async () => {
    const res = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/chili' });
    expect(res.status).toBe(201);
    chili = await as.json<Draft>(res);
    expect(chili).toMatchObject({ source_type: 'url', status: 'ready', input_ref: 'https://www.example-recipes.test/chili', created_by: 'jamie', recipe_id: null });
    expect(chili.draft).toMatchObject({
      title: 'Weeknight Turkey Chili', servings: 6, prep_minutes: 15, cook_minutes: 40, source_url: 'https://www.example-recipes.test/chili',
      source_site: 'example-recipes.test', emoji: '🍲', photo_key: null,
    });
    expect(chili.draft!.tags).toEqual(expect.arrayContaining(['Dinner', 'American', 'Chili', 'Turkey', 'Weeknight']));
    expect(chili.draft!.ingredients).toHaveLength(14);
    expect(chili.draft!.ingredients.find((i) => i.raw.startsWith('1 can (28 oz)'))).toMatchObject({ qty: 1, unit: 'can', item: 'crushed tomatoes', note: '28 oz' });
    expect(chili.draft!.ingredients.find((i) => i.raw.startsWith('1 1/2 lb'))).toMatchObject({ qty: 1.5, unit: 'lb', item: 'ground turkey' });
    expect(chili.draft!.steps).toHaveLength(5);
    expect(chili.draft!.steps[0]).toMatch(/^Heat the olive oil/);
    // "Sour cream and grated cheddar, to serve" has no amount: flagged for the review screen
    expect(chili.counts.missing).toBe(1);
    expect(chili.counts.read).toBe(13);
    expect(chili.photo_url).toBeNull(); // the mock fetcher has no images; a missing photo never fails an import
  });

  it('reads a plain top-level Recipe (pancakes) with a "4 servings" yield', async () => {
    const d = await as.json<Draft>(await as.post('/api/import/url', { url: 'https://www.example-recipes.test/pancakes' }));
    expect(d.draft).toMatchObject({ title: 'Fluffy Buttermilk Pancakes', servings: 4, prep_minutes: 10, cook_minutes: 15, emoji: '🥞' });
    expect(d.draft!.ingredients[0]).toMatchObject({ qty: 2, unit: 'cup', item: 'all-purpose flour' });
    expect(d.draft!.ingredients[8]).toMatchObject({ item: 'maple syrup', flag: 'missing', note: 'to serve' });
    expect(d.draft!.steps).toHaveLength(5);
  });

  it('fails cleanly for unknown pages and bad URLs', async () => {
    const miss = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/nothing-here' });
    expect(miss.status).toBe(422);
    expect(await miss.json()).toMatchObject({ error: 'fetch_failed', status: 404, reason: 'fetch_status_404' });
    expect((await as.post('/api/import/url', { url: 'not a url' })).status).toBe(400);
    expect((await as.post('/api/import/url', {})).status).toBe(400);
  });

  it('says why a page gave no recipe: the text is too short, or the draft has no ingredients', async () => {
    const short = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/short' });
    expect(short.status).toBe(422);
    expect(await short.json()).toMatchObject({ error: 'no_recipe_found', reason: expect.stringMatching(/^text_too_short\(\d+\)$/) });
    const essay = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/essay' });
    expect(essay.status).toBe(422);
    expect(await essay.json()).toMatchObject({ error: 'no_recipe_found', reason: 'ai_not_usable:no_ingredients' });
  });

  it('review: GET, PATCH, then save creates the recipe with ingredients and steps', async () => {
    const got = await as.json<Draft>(await as.get(`/api/drafts/${chili.id}`));
    expect(got.draft!.title).toBe('Weeknight Turkey Chili');
    const pending = await as.json<DraftsResponse>(await as.get('/api/drafts'));
    expect(pending.drafts.map((d) => d.id)).toContain(chili.id);

    const edited = { ...got.draft!, title: 'Turkey chili', ingredients: got.draft!.ingredients.map((i) => (i.flag === 'missing' ? { ...i, qty: 1, unit: 'cup', item: 'sour cream', flag: undefined } : i)) };
    const patched = await as.patch(`/api/drafts/${chili.id}`, { draft: edited });
    expect(patched.status).toBe(200);
    const p = await as.json<Draft>(patched);
    expect(p.draft!.title).toBe('Turkey chili');
    expect(p.counts).toMatchObject({ missing: 0, read: 14 });

    const saved = await as.post(`/api/drafts/${chili.id}/save`, {});
    expect(saved.status).toBe(201);
    const r = await as.json<Recipe>(saved);
    expect(r).toMatchObject({ title: 'Turkey chili', servings: 6, prep_minutes: 15, cook_minutes: 40, created_by: 'jamie', source_site: 'example-recipes.test' });
    expect(r.ingredients).toHaveLength(14);
    expect(r.ingredients.find((i) => i.item === 'sour cream')).toMatchObject({ qty: 1, unit: 'cup' });
    expect(r.steps).toHaveLength(5);
    expect((await as.json<Recipe>(await as.get(`/api/recipes/${r.id}`))).title).toBe('Turkey chili');

    const after = await as.json<Draft>(await as.get(`/api/drafts/${chili.id}`));
    expect(after).toMatchObject({ status: 'saved', recipe_id: r.id });
    const again = await as.post(`/api/drafts/${chili.id}/save`, {});
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'already_saved', recipe_id: r.id });
    expect((await as.patch(`/api/drafts/${chili.id}`, { draft: edited })).status).toBe(409);
    expect((await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.map((d) => d.id)).not.toContain(chili.id);
  });
});

describe('POST /api/import/caption (fixtures/captions)', () => {
  const caption = (name: string) => captionFx.captions.find((c) => c.file === name)!;

  it('returns the canned draft with guessed and missing amounts flagged', async () => {
    const text = 'Crispy smashed potatoes!! Boil baby potatoes, smash, roast with olive oil, salt, garlic powder and a handful of parmesan. Serve with sour cream and chives.';
    const res = await as.post('/api/import/caption', { text, source_url: 'https://www.tiktok.example/@cook/video/1' });
    expect(res.status).toBe(201);
    const d = await as.json<Draft>(res);
    expect(d).toMatchObject({ source_type: 'caption', status: 'ready' });
    expect(d.draft).toMatchObject({ title: caption('tiktok-smashed-potatoes.txt').draft.title, source_url: 'https://www.tiktok.example/@cook/video/1', source_site: 'tiktok.example' });
    const flags = d.draft!.ingredients.filter((i) => i.flag);
    expect(flags.filter((i) => i.flag === 'guessed').map((i) => i.raw)).toEqual(['a handful of parmesan']);
    expect(flags.filter((i) => i.flag === 'missing').length).toBe(7);
    expect(d.counts).toMatchObject({ guessed: 1, missing: 7 });
    expect(d.counts.read + d.counts.guessed + d.counts.missing + d.counts.unparsed).toBe(d.draft!.ingredients.length);
    expect(d.draft!.emoji).toBeTruthy(); // fallback art, no photo in a caption
  });

  it('normalises units the model wrote loosely ("cups" -> "cup") and keeps flags', async () => {
    const d = await as.json<Draft>(await as.post('/api/import/caption', { text: await Promise.resolve(caption('instagram-tuscan-chicken.txt').match_contains) + ' 4 chicken breasts ...' }));
    expect(d.draft!.title).toBe('Creamy Tuscan garlic chicken');
    expect(d.draft!.ingredients.find((i) => i.raw === '2 cups baby spinach')).toMatchObject({ unit: 'cup', qty: 2, item: 'baby spinach' });
    expect(d.draft!.ingredients.find((i) => i.raw === '4 cloves garlic, minced')?.unit ?? 'clove').toBe('clove');
    expect(d.draft!.ingredients.find((i) => i.raw === 'salt')).toMatchObject({ flag: 'missing', qty: null });
    expect(d.counts.missing).toBe(3);
  });

  it('validates the body', async () => {
    expect((await as.post('/api/import/caption', { text: 'short' })).status).toBe(400);
    expect((await as.post('/api/import/caption', {})).status).toBe(400);
    expect((await as.post('/api/import/caption', { text: 'x'.repeat(20001) })).status).toBe(400);
    expect((await as.post('/api/import/caption', { text: 'Some caption text here', source_url: 'nope' })).status).toBe(400);
  });

  it('says why the model failed when the extractor throws, and logs the host only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await as.post('/api/import/caption', { text: 'FAIL_EXTRACTION a caption long enough to read' });
      expect(res.status).toBe(502);
      expect(await res.json()).toMatchObject({ error: 'extraction_failed', reason: 'ai_threw:Error:mock extractor failure' });
      expect(warn).toHaveBeenCalledWith('import fail none stage=ai reason=ai_threw:Error:mock extractor failure');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('POST /api/import/photo', () => {
  it('reads a multipart image into a draft and keeps the scan until saved', async () => {
    const m = multipart(PNG);
    const res = await as.fetch('/api/import/photo', { method: 'POST', body: m.body, headers: m.headers });
    expect(res.status).toBe(201);
    const d = await as.json<Draft>(res);
    expect(d).toMatchObject({ source_type: 'photo', status: 'ready' });
    expect(d.input_ref).toMatch(/^drafts\/drf-[0-9a-f]+\.png$/);
    expect(d.draft!.ingredients.length).toBeGreaterThan(3);
    expect(await env.PHOTOS.head(d.input_ref!)).not.toBeNull();
    // discard removes the draft and the stored scan
    expect((await as.del(`/api/drafts/${d.id}`)).status).toBe(200);
    expect(await env.PHOTOS.head(d.input_ref!)).toBeNull();
    expect((await as.get(`/api/drafts/${d.id}`)).status).toBe(404);
    expect((await as.del(`/api/drafts/${d.id}`)).status).toBe(404);
  });

  it('rejects a missing file and non-image bytes, whatever the declared type', async () => {
    const none = multipart(null);
    expect((await as.fetch('/api/import/photo', { method: 'POST', body: none.body, headers: none.headers })).status).toBe(400);
    const bad = multipart(new TextEncoder().encode('<html>not an image at all</html>'), 'x.png', 'image/png');
    expect((await as.fetch('/api/import/photo', { method: 'POST', body: bad.body, headers: bad.headers })).status).toBe(415);
    expect((await as.post('/api/import/photo', { file: 'x' })).status).toBe(400); // JSON has no file
  });
});

describe('drafts', () => {
  it('manual drafts: create blank, edit, save', async () => {
    const blank = await as.json<Draft>(await as.post('/api/drafts', {}));
    expect(blank).toMatchObject({ source_type: 'manual', status: 'ready' });
    expect(blank.draft!.title).toBe('New recipe');
    const next = { ...blank.draft!, title: 'Grandma pancakes', servings: 4, ingredients: [{ raw: '2 cups flour', qty: null, unit: null, item: null, note: null, grp: null }], steps: ['Mix.', 'Fry.'] };
    const p = await as.json<Draft>(await as.patch(`/api/drafts/${blank.id}`, { draft: next }));
    expect(p.draft!.ingredients[0]).toMatchObject({ qty: 2, unit: 'cup', item: 'flour' }); // raw-only lines are parsed
    expect(p.draft!.emoji).toBe('🥞');
    const r = await as.json<Recipe>(await as.post(`/api/drafts/${blank.id}/save`, {}));
    expect(r.title).toBe('Grandma pancakes');
  });

  it('serves the copied photo, only lets a draft keep or drop it, and carries it to the recipe', async () => {
    await env.PHOTOS.put('recipes/draft-test.png', PNG, { httpMetadata: { contentType: 'image/png' } });
    const d = await as.json<Draft>(await as.post('/api/drafts', { draft: { title: 'With photo', photo_key: 'recipes/draft-test.png' } }));
    expect(d.photo_url).toBe(`/api/drafts/${d.id}/photo?v=${d.updated_at}`);
    const img = await as.get(`/api/drafts/${d.id}/photo`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect((await as.patch(`/api/drafts/${d.id}`, { draft: { ...d.draft!, photo_key: 'recipes/other.png' } })).status).toBe(400);
    expect((await as.patch(`/api/drafts/${d.id}`, { draft: { ...d.draft!, photo_key: 'display/x.webp' } })).status).toBe(400);
    const r = await as.json<Recipe>(await as.post(`/api/drafts/${d.id}/save`, {}));
    expect(r.photo_key).toBe('recipes/draft-test.png');
    expect(r.photo_url).toMatch(new RegExp(`^/api/recipes/${r.id}/photo\\?v=`));
    expect((await as.get(`/api/recipes/${r.id}/photo`)).status).toBe(200);
    // deleting the recipe deletes its photo
    await as.del(`/api/recipes/${r.id}`);
    expect(await env.PHOTOS.head('recipes/draft-test.png')).toBeNull();
  });

  it('dropping the photo in a PATCH deletes it from R2; unknown drafts 404', async () => {
    await env.PHOTOS.put('recipes/draft-drop.png', PNG, { httpMetadata: { contentType: 'image/png' } });
    const d = await as.json<Draft>(await as.post('/api/drafts', { draft: { title: 'Drop photo', photo_key: 'recipes/draft-drop.png' } }));
    await as.patch(`/api/drafts/${d.id}`, { draft: { ...d.draft!, photo_key: null } });
    expect(await env.PHOTOS.head('recipes/draft-drop.png')).toBeNull();
    expect((await as.get('/api/drafts/drf-nope')).status).toBe(404);
    expect((await as.post('/api/drafts/drf-nope/save', {})).status).toBe(404);
    expect((await as.patch('/api/drafts/drf-nope', { draft: d.draft })).status).toBe(404);
  });
});

describe('draft photo swap', () => {
  const up = async () => {
    const form = new FormData();
    form.set('photo', new File([PNG], 'p.png', { type: 'image/png' }));
    const mp = new Response(form);
    const res = await as.fetch('/api/recipes/photo', { method: 'POST', body: await mp.arrayBuffer(), headers: { 'content-type': mp.headers.get('content-type')! } });
    return (await as.json<{ photo_key: string }>(res)).photo_key;
  };

  it('swaps to an uploaded key and deletes the old draft photo', async () => {
    await env.PHOTOS.put('recipes/draft-old.png', PNG, { httpMetadata: { contentType: 'image/png' } });
    const d = await as.json<Draft>(await as.post('/api/drafts', { draft: { title: 'Swap', photo_key: 'recipes/draft-old.png' } }));
    const key = await up();
    const res = await as.patch(`/api/drafts/${d.id}`, { draft: { ...d.draft!, photo_key: key } });
    expect(res.status).toBe(200);
    expect((await as.json<Draft>(res)).draft!.photo_key).toBe(key);
    expect(await env.PHOTOS.head('recipes/draft-old.png')).toBeNull();
    expect(await env.PHOTOS.head(key)).not.toBeNull();
  });

  it("rejects another recipe's photo key", async () => {
    const key = await up();
    await as.post('/api/recipes', { title: 'Has photo', photo_key: key });
    const d = await as.json<Draft>(await as.post('/api/drafts', { draft: { title: 'Wants it' } }));
    const res = await as.patch(`/api/drafts/${d.id}`, { draft: { ...d.draft!, photo_key: key } });
    expect(res.status).toBe(400);
    expect(await as.json(res)).toEqual({ error: 'photo_in_use' });
  });
});

describe('copyImageToR2', () => {
  it('stores sniffed images under recipes/<name>.<ext>, ignoring the declared type', async () => {
    const key = await copyImageToR2(env.PHOTOS, 'https://x.example/a.jpg', async () => ({ bytes: PNG, mime: 'image/jpeg' }), 'copy1');
    expect(key).toBe('recipes/copy1.png');
    const obj = await env.PHOTOS.get(key!);
    expect(obj?.httpMetadata?.contentType).toBe('image/png');
  });
  it('returns null for no URL, no fetcher, a failing fetcher, or a non-image', async () => {
    const ok = async () => ({ bytes: PNG, mime: 'image/png' });
    expect(await copyImageToR2(env.PHOTOS, null, ok, 'n1')).toBeNull();
    expect(await copyImageToR2(env.PHOTOS, 'https://x.example/a.png', null, 'n2')).toBeNull();
    expect(await copyImageToR2(env.PHOTOS, 'https://x.example/a.png', async () => { throw new Error('boom'); }, 'n3')).toBeNull();
    expect(await copyImageToR2(env.PHOTOS, 'https://x.example/a.png', async () => null, 'n4')).toBeNull();
    expect(await copyImageToR2(env.PHOTOS, 'https://x.example/a.png', async () => ({ bytes: new TextEncoder().encode('<html>nope nope</html>'), mime: 'image/png' }), 'n5')).toBeNull();
  });
});
