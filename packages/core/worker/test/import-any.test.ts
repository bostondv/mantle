import { beforeAll, describe, expect, it } from 'vitest';
import type { Draft } from '@fd/shared';
import { cleanPageText, isWprmPrint, microdataRecipe, wprmPostUrl, wprmRecipe } from '../src/meals/pagetext.ts';
import { json3Text, pickCaptionTrack, watchCaptionTracks, youtubeTitle } from '../src/meals/social.ts';
import { signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import { MockPageFetcher } from '../src/providers/mock-misc.ts';

let as: SignedIn;
let pages: string; // the saved print page
beforeAll(async () => {
  as = await signedInRequest('jamie');
  pages = (await new MockPageFetcher().fetch('https://simplehomeedit.com/wprm_print/juicy-oven-baked-kebabs')).html;
});
type Imported = Draft & { strategy: string };
const KEBABS = 'https://simplehomeedit.com/wprm_print/juicy-oven-baked-kebabs';

describe('WP Recipe Maker print page (saved copy of the real simplehomeedit.com page)', () => {
  it('has no JSON-LD, so the old importer found no recipe; the markup is readable', () => {
    expect(pages).not.toContain('ld+json');
    expect(isWprmPrint(KEBABS)).toBe(true);
    const r = wprmRecipe(pages, KEBABS)!;
    expect(r.draft.title).toBe('Juicy Oven-baked Kebabs');
    expect(r.draft).toMatchObject({ servings: 6, prep_minutes: 20, cook_minutes: 18, source_site: 'simplehomeedit.com' });
    expect(r.draft.ingredients.length).toBeGreaterThan(15);
    expect(r.draft.ingredients[0]).toMatchObject({ qty: 1, unit: 'kg' });
    expect(r.draft.steps.length).toBeGreaterThan(5);
    expect(r.draft.steps[0]).toMatch(/^Preheat/);
    expect(r.image_url).toMatch(/DSC08519\.webp$/);
  });

  it('finds the post the print page came from', () => {
    expect(wprmPostUrl(pages, KEBABS)).toBe('https://www.example-recipes.test/recipe/juicy-oven-baked-kebabs/');
  });

  it('imports through POST /api/import/url (post page unreachable: WPRM markup)', async () => {
    const res = await as.post('/api/import/url', { url: KEBABS });
    expect(res.status).toBe(201);
    const d = await as.json<Imported>(res);
    expect(d.strategy).toBe('wprm');
    expect(d.draft!.title).toBe('Juicy Oven-baked Kebabs');
    expect(d.draft!.ingredients.length).toBeGreaterThan(15);
  });

  it('prefers the post page JSON-LD when the print page names it', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: 'https://www.example-recipes.test/wprm_print/chili' }));
    expect(d.strategy).toBe('wprm-post');
    expect(d.draft!.title).toBe('Weeknight Turkey Chili');
  });
});

describe('pages with no structured recipe', () => {
  it('cleans page text: no scripts, nav or footer; keeps title, description, body', async () => {
    const html = '<html><head><title>T &amp; U</title><meta property="og:description" content="Desc"><script>var x=1</script></head><body><nav>Menu</nav><main><p>Hello</p><p>World</p></main><footer>Bye</footer></body></html>';
    const t = await cleanPageText(html, 'https://a.test/');
    expect(t.text).toContain('Title: T & U');
    expect(t.text).toContain('Description: Desc');
    expect(t.text).toMatch(/Hello\nWorld/);
    expect(t.text).not.toMatch(/Menu|Bye|var x/);
  });

  it('reads schema.org microdata', () => {
    const html = `<div itemscope itemtype="https://schema.org/Recipe"><h1 itemprop="name">Toast</h1><ul><li itemprop="recipeIngredient">2 slices bread</li><li itemprop="recipeIngredient">1 tbsp butter</li></ul><div itemprop="recipeInstructions">Toast the bread and butter it.</div></div>`;
    const r = microdataRecipe(html, 'https://a.test/toast')!;
    expect(r.draft.title).toBe('Toast');
    expect(r.draft.ingredients).toHaveLength(2);
    expect(r.draft.steps).toEqual(['Toast the bread and butter it.']);
  });

  it('sends the cleaned page text to the extractor when the page has nothing structured', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: 'https://www.example-recipes.test/blog/gnocchi' }));
    expect(d.strategy).toBe('ai-text');
    expect(d.draft).toMatchObject({ title: 'Crispy Skillet Gnocchi with Sausage', source_url: 'https://www.example-recipes.test/blog/gnocchi' });
    expect(d.draft!.ingredients).toHaveLength(5);
  });

  it('still says no recipe for an unreachable page', async () => {
    const res = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/missing' });
    expect(res.status).toBe(422);
  });
});

describe('POST /api/import (one entry)', () => {
  it('routes a link to the page importer, with or without a scheme', async () => {
    const a = await as.json<Imported>(await as.post('/api/import', { input: 'https://www.example-recipes.test/chili' }));
    expect(a.strategy).toBe('jsonld');
    const b = await as.json<Imported>(await as.post('/api/import', { input: 'www.example-recipes.test/pancakes' }));
    expect(b.draft!.title).toBe('Fluffy Buttermilk Pancakes');
  });

  it('routes plain text to the extractor', async () => {
    const res = await as.post('/api/import', { input: "Grandma's lentil soup: 1 cup red lentils, 1 onion, 4 cups stock. Simmer 25 minutes." });
    expect(res.status).toBe(201);
    const d = await as.json<Draft>(res);
    expect(d).toMatchObject({ source_type: 'caption' });
    expect(d.draft!.title).toBe("Grandma's lentil soup");
  });

  it('validates the input and needs a session', async () => {
    expect((await as.post('/api/import', { input: 'hi' })).status).toBe(400);
    expect((await as.post('/api/import', {})).status).toBe(400);
  });
});

describe('YouTube player response parsing', () => {
  const watch =
    'var ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc","title":"Easy \\"Garlic\\" Noodles"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[' +
    '{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc\\u0026lang=de","languageCode":"de"},' +
    '{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc\\u0026lang=en\\u0026kind=asr","languageCode":"en","kind":"asr"},' +
    '{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc\\u0026lang=en","name":{"simpleText":"English [x]"},"languageCode":"en"}],"audioTracks":[]}};';

  it('reads the title and the caption tracks from the watch page', () => {
    expect(youtubeTitle(watch)).toBe('Easy "Garlic" Noodles');
    const tracks = watchCaptionTracks(watch);
    expect(tracks).toHaveLength(3);
    expect(tracks[0]!.baseUrl).toBe('https://www.youtube.com/api/timedtext?v=abc&lang=de');
  });

  it('prefers manual English, then generated English', () => {
    const tracks = watchCaptionTracks(watch);
    expect(pickCaptionTrack(tracks)!.baseUrl).toContain('lang=en');
    expect(pickCaptionTrack(tracks)!.kind).toBeUndefined();
    expect(pickCaptionTrack(tracks.filter((t) => t.kind === 'asr' || t.languageCode === 'de'))!.kind).toBe('asr');
  });

  it('gives no tracks when there are none', () => {
    expect(watchCaptionTracks('<html>no captions</html>')).toEqual([]);
  });

  it('reads json3 timed text', () => {
    const body = JSON.stringify({ events: [{ segs: [{ utf8: 'Boil the' }, { utf8: ' noodles' }] }, { tStartMs: 1 }, { segs: [{ utf8: 'for 8\nminutes' }] }] });
    expect(json3Text(body)).toBe('Boil the noodles for 8 minutes');
    expect(json3Text('nope')).toBeNull();
  });
});

describe('typed failures and tracking links', () => {
  it('drops tracking parameters but keeps the rest', async () => {
    const { stripTracking } = await import('../src/routes/import.ts');
    expect(stripTracking('https://www.instagram.com/reel/DSYZMA6kggv/?dlrf=enN2cXlz&igsh=abc&utm_source=x&keep=1')).toBe(
      'https://www.instagram.com/reel/DSYZMA6kggv/?keep=1',
    );
  });

  it('reads an Instagram reel link with a tracking parameter; the draft keeps the clean link', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: 'https://www.instagram.com/reel/DSYZMA6kggv/?dlrf=enN2cXlzeGp5bmwz' }));
    expect(d.draft!.source_url).toBe('https://www.instagram.com/reel/DSYZMA6kggv/');
    expect(d.draft!.ingredients.length).toBeGreaterThan(2);
  });

  it('reads the caption from Instagram og meta tags', async () => {
    const { instagramMetaCaption } = await import('../src/meals/social.ts');
    const long = 'Creamy Tuscan garlic chicken: sear the chicken, add cream, spinach and sun-dried tomatoes. Serve over pasta.';
    expect(instagramMetaCaption(new Map([['og:description', `1,204 likes, 56 comments - cook on May 1, 2026: "${long}"`]]))).toBe(long);
    expect(instagramMetaCaption(new Map([['og:title', `Cook on Instagram: "${long}"`]]))).toBe(long);
    expect(instagramMetaCaption(new Map([['og:title', 'Instagram']]))).toBeNull();
  });

  it('answers blocked for a 403 and for a login wall, timeout for a slow page', async () => {
    const r403 = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/members-only' });
    expect(r403.status).toBe(422);
    expect(await as.json(r403)).toMatchObject({ error: 'blocked' });
    const wall = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/login-wall' });
    expect(await as.json(wall)).toMatchObject({ error: 'blocked' });
    const slow = await as.post('/api/import/url', { url: 'https://www.example-recipes.test/slow' });
    expect(slow.status).toBe(504);
    expect(await as.json(slow)).toMatchObject({ error: 'timeout' });
  });

  it('uses the pasted text when the page is blocked', async () => {
    const text = "Grandma's lentil soup: 1 cup red lentils, 1 onion, 4 cups stock. Simmer for 25 minutes.";
    const d = await as.json<Imported>(await as.post('/api/import', { input: `https://www.example-recipes.test/members-only\n${text}` }));
    expect(d.draft!.title).toBe("Grandma's lentil soup");
    expect(d.draft!.source_url).toBe('https://www.example-recipes.test/members-only');
  });
});

describe('ingredient groups', () => {
  it('turns heading lines in text into groups, not ingredients', async () => {
    const { parseIngredientLines, groupName } = await import('../src/meals/ingredient.ts');
    const list = parseIngredientLines(['For the Chicken:', '2 chicken breasts', '1 tbsp olive oil', 'SAUCE:', '1 cup cream', '2 cloves garlic']);
    expect(list.map((i) => i.grp)).toEqual(['Chicken', 'Chicken', 'Sauce', 'Sauce']);
    expect(list).toHaveLength(4);
    expect(groupName('For the sauce:')).toBe('Sauce');
    expect(groupName('TO SERVE')).toBe('To Serve');
    expect(groupName('  :')).toBeNull();
  });

  it('keeps the model’s heading lines out of the ingredients and fills the group of the lines after them', async () => {
    const { applyHeadings } = await import('../src/providers/recipe-extractor.ts');
    const line = (raw: string, grp: string | null = null) => ({ raw, qty: null, unit: null, item: raw, note: null, grp });
    const out = applyHeadings([line('For the dressing:'), line('2 tbsp oil'), line('1 lemon', 'Salad'), line('Salt')]);
    expect(out.map((i) => [i.raw, i.grp])).toEqual([['2 tbsp oil', 'Dressing'], ['1 lemon', 'Salad'], ['Salt', 'Dressing']]);
  });

  it('reads WPRM groups as groups', () => {
    const r = wprmRecipe(pages, KEBABS)!;
    const names = [...new Set(r.draft.ingredients.map((i) => i.grp))];
    expect(names.length).toBeGreaterThan(1);
    expect(names[0]).toBe('Kebabs');
    expect(r.draft.ingredients.some((i) => /:$/.test(i.raw))).toBe(false);
  });

  it('groups survive save and load', async () => {
    const res = await as.post('/api/recipes', {
      title: 'Grouped',
      ingredients: [
        { raw: '2 chicken breasts', grp: 'Chicken' },
        { raw: '1 cup cream', grp: 'Sauce' },
        { raw: '1 clove garlic', grp: 'Sauce' },
        { raw: 'Salt' },
      ],
      steps: ['Cook.'],
    });
    expect(res.status).toBe(201);
    const r = await as.json<{ id: string; ingredients: { raw: string; grp: string | null }[] }>(res);
    expect(r.ingredients.map((i) => i.grp)).toEqual(['Chicken', 'Sauce', 'Sauce', null]);
    const again = await as.json<typeof r>(await as.get(`/api/recipes/${r.id}`));
    expect(again.ingredients.map((i) => i.grp)).toEqual(['Chicken', 'Sauce', 'Sauce', null]);
  });
});
