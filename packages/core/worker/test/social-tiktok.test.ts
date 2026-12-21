import { beforeAll, describe, expect, it } from 'vitest';
import type { Draft, DraftsResponse } from '@fd/shared';
import { peekSocial } from '../src/meals/social.ts';
import { MockPageFetcher } from '../src/providers/mock-misc.ts';
import { splitRunOnIngredient, WorkersAiExtractor } from '../src/providers/recipe-extractor.ts';
import { signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import captionFx from '../../../../fixtures/captions/index.json';

let as: SignedIn;
beforeAll(async () => {
  as = await signedInRequest('jamie');
});

/** A draft response: the Draft plus the `strategy` the import used. */
type Imported = Draft & { strategy: string; recipe_page: string | null };

const u = (s: string) => new URL(s);
const caption = (file: string) => captionFx.captions.find((c) => c.file === file)!.draft.title;
const POTATOES = caption('tiktok-smashed-potatoes.txt'); // the mock extractor's title for "crispy smashed potatoes"
const CHILI = 'Weeknight Turkey Chili'; // the recipe at https://www.example-recipes.test/chili (JSON-LD)
const TIKTOK = 'https://www.tiktok.com/@cook/video/7300000000000000001';
const TIKTOK_CHILI = 'https://www.tiktok.com/@cook/video/7312222222222222222'; // oEmbed title links a recipe page
const TIKTOK_VLOG = 'https://www.tiktok.com/@cook/video/7311111111111111111'; // a caption with no recipe in it
const TIKTOK_GONE = 'https://www.tiktok.com/@cook/video/7399999999999999999'; // no oEmbed: the video can't be read

const TIKTOK_PAGE = 'https://www.tiktok.com/@cook/video/7300000000000000009'; // oEmbed has no title; the video page has the caption

describe('TikTok video page', () => {
  it('reads the caption and cover from the page JSON', async () => {
    const p = await peekSocial('TikTok', u(TIKTOK_PAGE), new MockPageFetcher(), true);
    expect(p).toMatchObject({ strategy: 'tiktok-page', image_url: 'https://p16-sign.tiktokcdn-us.com/fixture-page-origin.jpeg' });
    expect(p.caption).toContain('Crispy smashed potatoes');
  });

  it('follows a short link and reads the page', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: 'https://vm.tiktok.com/ZMpage/' }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_site: 'TikTok' });
    expect(d.strategy).toBe('tiktok-page>caption');
  });
});

describe('TikTok photos and short links', () => {
  it('takes the photo from the oEmbed thumbnail', async () => {
    expect((await peekSocial('TikTok', u(TIKTOK), new MockPageFetcher(), false)).image_url).toBe('https://p16-sign.tiktokcdn-us.com/fixture-cover.jpeg');
  });
});

describe('POST /api/import/url: TikTok posts', () => {
  it('reads a TikTok caption from oEmbed title', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: TIKTOK }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: TIKTOK, source_site: 'TikTok' });
    expect(d.strategy).toBe('tiktok-oembed>caption');
  });

  it('follows a vm.tiktok.com short link to the video before reading oEmbed', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: 'https://vm.tiktok.com/ZMabc123/' }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: 'https://vm.tiktok.com/ZMabc123/', source_site: 'TikTok' });
  });

  it('follows a vt.tiktok.com short link the same way', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: 'https://vt.tiktok.com/ZSabc456/' }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: 'https://vt.tiktok.com/ZSabc456/', source_site: 'TikTok' });
  });

  it('a short link that lands on another site is not read as a TikTok post: caption_needed', async () => {
    const short = 'https://vm.tiktok.com/ZMoffsite/';
    expect(await as.json(await as.post('/api/import/url', { url: short }))).toMatchObject({ error: 'caption_needed', source_url: short, source_site: 'TikTok' });
  });

  it('a caption with a recipe link imports that recipe page, and the TikTok link stays the source', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: TIKTOK_CHILI }));
    expect(d.draft).toMatchObject({ title: CHILI, source_url: TIKTOK_CHILI, source_site: 'TikTok · example-recipes.test' });
    expect(d.strategy).toBe('tiktok-oembed>recipe-link');
    expect(d.recipe_page).toBe('https://www.example-recipes.test/chili');
  });

  it('a caption with no recipe asks for the caption, and saves no draft', async () => {
    const before = (await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length;
    const res = await as.post('/api/import/url', { url: TIKTOK_VLOG });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed', source_url: TIKTOK_VLOG, source_site: 'TikTok' });
    expect((await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length).toBe(before);
  });

  it('a video with no oEmbed asks for the caption', async () => {
    expect(await as.json(await as.post('/api/import/url', { url: TIKTOK_GONE }))).toMatchObject({ error: 'caption_needed', source_url: TIKTOK_GONE, source_site: 'TikTok' });
  });
});

describe('run-on ingredient lines', () => {
  // the TikTok pasta caption as Llama 3.3 returned it: one ingredient whose raw is the whole list
  const RUN_ON = '2 pints tomato 1 shallot 3 cloves garlic 1/2 cup olive oil Salt Thyme Feta 8 oz block';
  const line = (raw: string) => ({ raw, qty: null, unit: null, item: null, note: null, grp: null });

  it('splits the pasta caption into its seven ingredients, the name before "8 oz block" joined to it', () => {
    const out = splitRunOnIngredient(line(RUN_ON));
    expect(out.map((i) => i.raw)).toEqual(['2 pints tomato', '1 shallot', '3 cloves garlic', '1/2 cup olive oil', 'Salt', 'Thyme', 'Feta 8 oz block']);
    expect(out.map((i) => [i.qty, i.unit, i.item, i.note, i.flag])).toEqual([
      [2, 'pt', 'tomato', null, undefined],
      [1, null, 'shallot', null, undefined],
      [3, 'clove', 'garlic', null, undefined],
      [0.5, 'cup', 'olive oil', null, undefined],
      [null, null, 'salt', null, 'missing'],
      [null, null, 'thyme', null, 'missing'],
      [8, 'oz', 'feta', 'block', undefined],
    ]);
  });

  it('leaves a line with one quantity alone, and does not split on "plus 1 tbsp"', () => {
    expect(splitRunOnIngredient(line('2 cups flour, sifted'))).toEqual([line('2 cups flour, sifted')]);
    expect(splitRunOnIngredient(line('2 cups flour plus 1 tbsp sugar'))).toHaveLength(1);
  });

  it('a TikTok caption that the model returns as one run-on line comes back as seven ingredients from the extractor', async () => {
    const ai = {
      async run() {
        return { title: 'TikTok pasta', ingredients: [line(RUN_ON)], steps: ['Put it in a pot and bake at 400 for 40 min.'] };
      },
    };
    const d = await new WorkersAiExtractor(ai).fromCaption('This is TikTok Pasta - super easy recipe!');
    expect(d.ingredients).toHaveLength(7);
    expect(d.ingredients[6]).toMatchObject({ raw: 'Feta 8 oz block', item: 'feta', qty: 8, unit: 'oz' });
    expect(d.steps).toEqual(['Put it in a pot and bake at 400 for 40 min.']);
  });
});
