import { beforeAll, describe, expect, it } from 'vitest';
import type { Draft, DraftsResponse } from '@fd/shared';
import { instagramCaption, instagramEmbedCaption, instagramEmbedImage, instagramEmbedUrl, peekSocial } from '../src/meals/social.ts';
import { MockPageFetcher } from '../src/providers/mock-misc.ts';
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
const TUSCAN = caption('instagram-tuscan-chicken.txt'); // the mock extractor's title for "Creamy Tuscan garlic chicken"
const POTATOES = caption('tiktok-smashed-potatoes.txt'); // ... and for "crispy smashed potatoes"
const CHILI = 'Weeknight Turkey Chili'; // the recipe at https://www.example-recipes.test/chili (JSON-LD)
const IG_REEL = 'https://www.instagram.com/reel/Dc1fdBsviaY/?vrfl=aDRlZ2VkaHF1emRy';
const IG_LOGIN = 'https://www.instagram.com/reel/LoginWall01/';
const IG_EMBED_RECIPE = 'https://www.instagram.com/reels/Embed0001/'; // embed caption links a recipe page (/reels/ is read as /reel/)
const IG_LINKTREE = 'https://www.instagram.com/p/Linktree01/'; // embed caption links only linktr.ee
const IG_MOBILE = 'https://m.instagram.com/p/Mobile0001/'; // the mobile site, same embed page as www
const IG_VLOG = 'https://www.instagram.com/reel/Vlog00001/'; // embed caption with no recipe in it

describe('Instagram URLs', () => {
  it('a post, reel or reels link, on www or m., is read from the same embed page', () => {
    expect(instagramEmbedUrl(u('https://www.instagram.com/p/ABC123/'))).toBe('https://www.instagram.com/p/ABC123/embed/captioned/');
    expect(instagramEmbedUrl(u('https://instagram.com/reel/Dc1fdBsviaY/?vrfl=x'))).toBe('https://www.instagram.com/reel/Dc1fdBsviaY/embed/captioned/');
    expect(instagramEmbedUrl(u('https://www.instagram.com/reels/Dc1fdBsviaY/?x=1'))).toBe('https://www.instagram.com/reel/Dc1fdBsviaY/embed/captioned/');
    expect(instagramEmbedUrl(u('https://m.instagram.com/reels/Dc1fdBsviaY/?igsh=abc'))).toBe('https://www.instagram.com/reel/Dc1fdBsviaY/embed/captioned/');
    expect(instagramEmbedUrl(u('https://m.instagram.com/p/ABC123/'))).toBe('https://www.instagram.com/p/ABC123/embed/captioned/');
  });
});

describe('Instagram caption text', () => {
  it('strips the likes and comments prefix and the quotes from an Instagram description', () => {
    expect(instagramCaption('21K likes, 37K comments: "Creamy Tuscan garlic chicken, 4 breasts."')).toBe('Creamy Tuscan garlic chicken, 4 breasts.');
    expect(instagramCaption('1,204 likes, 56 comments - everylastbite (@everylastbite) on October 3, 2026: “Sheet pan fajitas, 30 minutes.”')).toBe(
      'Sheet pan fajitas, 30 minutes.',
    );
    expect(instagramCaption('3 likes: "Likes only, the caption follows here"')).toBe('Likes only, the caption follows here');
    expect(instagramCaption('Plain text with no prefix at all')).toBe('Plain text with no prefix at all');
    expect(instagramCaption('21K likes, 37K comments: ""')).toBeNull();
  });

  it('reads an Instagram embed caption: username and "View all" dropped, line breaks kept, entities decoded', () => {
    expect(
      instagramEmbedCaption(
        '<div class="Caption"><a class="CaptionUsername" href="/x">x</a><br /><br />One &lt;b&gt;<br />Two<div class="CaptionComments"><a>View all 12 comments</a></div></div>',
      ),
    ).toBe('One <b>\nTwo');
    expect(instagramEmbedCaption('<div class="Caption">Hi &#064;cook<br />View all 1,204 comments</div>')).toBe('Hi @cook');
    expect(instagramEmbedCaption('<p>no caption here</p>')).toBeNull();
  });

  it('takes the embed photo as an absolute http(s) URL, and no other', () => {
    expect(instagramEmbedImage('<img class="EmbeddedMediaImage" alt="" src="https://cdn.test/a.jpg?x=1&amp;y=2" />')).toBe('https://cdn.test/a.jpg?x=1&y=2');
    expect(instagramEmbedImage('<img class="EmbeddedMediaImage" src="/relative.jpg" />')).toBeNull();
    expect(instagramEmbedImage('<img class="EmbeddedMediaImage" src="javascript:alert(1)" />')).toBeNull();
    expect(instagramEmbedImage('<p>no image</p>')).toBeNull();
  });
});

describe('Instagram photos', () => {
  it('takes the photo from og:image on a post whose embed page gives none', async () => {
    const peek = await peekSocial('Instagram', u(IG_REEL), new MockPageFetcher(), true);
    expect(peek).toMatchObject({ strategy: 'instagram-og', image_url: 'https://scontent.cdninstagram.com/v/t51.2885-15/fixture-reel.jpg?stp=dst-jpg&oh=fixture' });
  });

  it('reads the embed page: the full caption and its photo (the embed image, not og:image)', async () => {
    const fetcher = new MockPageFetcher();
    const peek = await peekSocial('Instagram', u(IG_EMBED_RECIPE), fetcher, true);
    expect(peek.caption).toBe(
      'Weeknight chili, the one my family asks for every week & it freezes well.\nFull steps and amounts are on my site. Follow @cook and comment CHILI for the link.\nhttps://www.example-recipes.test/chili',
    );
    expect(peek).toMatchObject({ strategy: 'instagram-embed', image_url: 'https://scontent.cdninstagram.com/v/fixture-embed.jpg?stp=dst-jpg&oh=fixture' });
    expect((await peekSocial('Instagram', u(IG_LINKTREE), fetcher, false)).image_url).toBe(
      'https://scontent.cdninstagram.com/v/fixture-embed-linktree.jpg?stp=dst-jpg&oh=fixture',
    );
  });
});

describe('POST /api/import/url: Instagram posts', () => {
  it('reads an Instagram reel caption from og:description into a draft that keeps the original link', async () => {
    const res = await as.post('/api/import/url', { url: IG_REEL });
    expect(res.status).toBe(201);
    const d = await as.json<Imported>(res);
    expect(d).toMatchObject({ source_type: 'url', status: 'ready', input_ref: IG_REEL, recipe_id: null, photo_url: null });
    expect(d.draft).toMatchObject({ title: TUSCAN, source_url: IG_REEL, source_site: 'Instagram', photo_key: null });
    expect(d.strategy).toBe('instagram-og>caption');
    expect(d.recipe_page).toBeNull();
  });

  it('imports the recipe page a reel caption links to: the social link stays the source, the page is named in the response', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IG_EMBED_RECIPE }));
    expect(d.draft).toMatchObject({ title: CHILI, source_url: IG_EMBED_RECIPE, source_site: 'Instagram · example-recipes.test' });
    expect(d.strategy).toBe('instagram-embed>recipe-link');
    expect(d.recipe_page).toBe('https://www.example-recipes.test/chili');
    expect(d.input_ref).toBe(IG_EMBED_RECIPE);
  });

  it('extracts the caption when the only link is a link-in-bio page (no recipe page is fetched)', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IG_LINKTREE }));
    expect(d.draft).toMatchObject({ title: TUSCAN, source_url: IG_LINKTREE, source_site: 'Instagram' });
    expect(d.strategy).toBe('instagram-embed>caption');
    expect(d.recipe_page).toBeNull();
  });

  it('reads an m.instagram.com post the same as www, keeping the link the user shared', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IG_MOBILE }));
    expect(d.draft).toMatchObject({ title: TUSCAN, source_url: IG_MOBILE, source_site: 'Instagram' });
    expect(d.strategy).toBe('instagram-embed>caption');
  });

  it('a reel whose caption has no recipe asks for the caption, and saves no draft', async () => {
    const before = (await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length;
    const res = await as.post('/api/import/url', { url: IG_VLOG });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed', source_url: IG_VLOG, source_site: 'Instagram' });
    expect((await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length).toBe(before);
  });

  it('imports the recipe page linked from a pasted caption', async () => {
    const pasted = 'Weeknight chili for the whole family, the full recipe with amounts is at https://www.example-recipes.test/chili.';
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IG_LOGIN, text: pasted }));
    expect(d.draft).toMatchObject({ title: CHILI, source_url: IG_LOGIN, source_site: 'Instagram · example-recipes.test' });
    expect(d.strategy).toBe('pasted>recipe-link');
    expect(d.recipe_page).toBe('https://www.example-recipes.test/chili');
  });

  it('tries at most two linked pages: a third link is not read, so the caption is extracted instead', async () => {
    const pasted = `Creamy Tuscan garlic chicken, the full recipe is at https://www.example-recipes.test/missing-one and https://www.example-recipes.test/missing-two and https://www.example-recipes.test/pancakes.`;
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IG_LOGIN, text: pasted }));
    expect(d.draft).toMatchObject({ title: TUSCAN, source_url: IG_LOGIN });
    expect(d.strategy).toBe('pasted>caption');
  });

  it('reads the second linked page when the first is missing', async () => {
    const pasted = 'Fluffy pancakes for breakfast, the full recipe is at https://www.example-recipes.test/missing-one and https://www.example-recipes.test/pancakes.';
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IG_LOGIN, text: pasted }));
    expect(d.draft).toMatchObject({ title: 'Fluffy Buttermilk Pancakes', source_url: IG_LOGIN });
    expect(d.strategy).toBe('pasted>recipe-link');
    expect(d.recipe_page).toBe('https://www.example-recipes.test/pancakes');
  });

  it('asks for the caption when an Instagram post shows only a login wall', async () => {
    const res = await as.post('/api/import/url', { url: IG_LOGIN });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed', source_url: IG_LOGIN, source_site: 'Instagram' });
  });

  it('asks for the caption when the post cannot be fetched at all', async () => {
    const missing = 'https://www.instagram.com/reel/NotSaved01/';
    expect(await as.json(await as.post('/api/import/url', { url: missing }))).toMatchObject({ error: 'caption_needed', source_url: missing, source_site: 'Instagram' });
  });

  it('a pasted caption (text, 40 characters or more) is used and the caption is not fetched; it wins over the page', async () => {
    const pasted = 'Crispy smashed potatoes, boil them, smash, roast with olive oil and salt.';
    const d = await as.json<Draft>(await as.post('/api/import/url', { url: IG_LOGIN, text: pasted }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: IG_LOGIN, source_site: 'Instagram' });
    // the pasted text wins over what the page says
    const over = await as.json<Draft>(await as.post('/api/import/url', { url: IG_REEL, text: pasted }));
    expect(over.draft!.title).toBe(POTATOES);
  });

  it('ignores a pasted caption that is too short, and asks for one', async () => {
    const res = await as.post('/api/import/url', { url: IG_LOGIN, text: 'Yum, so good' });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed' });
  });
});
