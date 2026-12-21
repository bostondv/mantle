import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Draft, DraftsResponse } from '@fd/shared';
import { checkFetchUrl, FetchPageFetcher, FetchRefused, MAX_IMAGE_BYTES, MAX_PAGE_BYTES } from '../src/providers/fetch-page.ts';
import type { PageFetcher } from '../src/providers/types.ts';
import { captionLinks, metaTags, oembedOf, peekSocial, socialSite } from '../src/meals/social.ts';
import { signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';

let as: SignedIn;
beforeAll(async () => {
  as = await signedInRequest('jamie');
});
afterEach(() => {
  vi.restoreAllMocks();
});

const u = (s: string) => new URL(s);
const IG_REEL = 'https://www.instagram.com/reel/Dc1fdBsviaY/?vrfl=aDRlZ2VkaHF1emRy';
const IG_LOGIN = 'https://www.instagram.com/reel/LoginWall01/';
const IG_EMBED_RECIPE = 'https://www.instagram.com/reels/Embed0001/';
const TIKTOK = 'https://www.tiktok.com/@cook/video/7300000000000000001';
const TIKTOK_VLOG = 'https://www.tiktok.com/@cook/video/7311111111111111111';
const YT_DESC = 'https://youtube.com/shorts/Ab3dEf5GhIj?feature=share';

describe('social links', () => {
  it('recognises the Instagram, TikTok and YouTube link forms; any other link is a recipe page', () => {
    expect(socialSite(u('https://www.instagram.com/p/ABC123/'))).toBe('Instagram');
    expect(socialSite(u('https://instagram.com/reel/Dc1fdBsviaY/?vrfl=x'))).toBe('Instagram');
    expect(socialSite(u('https://www.instagram.com/reels/Dc1fdBsviaY/'))).toBe('Instagram');
    expect(socialSite(u('https://m.instagram.com/p/ABC123/'))).toBe('Instagram');
    expect(socialSite(u('https://m.instagram.com/reel/Dc1fdBsviaY/?igsh=abc'))).toBe('Instagram');
    expect(socialSite(u('https://www.instagram.com/everylastbite/'))).toBeNull();
    expect(socialSite(u('https://www.instagram.com/explore/'))).toBeNull();
    expect(socialSite(u('https://www.tiktok.com/@cook/video/7300000000000000001'))).toBe('TikTok');
    expect(socialSite(u('https://m.tiktok.com/v/7300000000000000001'))).toBe('TikTok');
    expect(socialSite(u('https://vm.tiktok.com/ZMabc123/'))).toBe('TikTok');
    expect(socialSite(u('https://vt.tiktok.com/ZSabc456/'))).toBe('TikTok');
    expect(socialSite(u('https://tiktok.example/@cook'))).toBeNull();
    expect(socialSite(u('https://youtu.be/Ab3dEf5GhIj?si=x'))).toBe('YouTube');
    expect(socialSite(u('https://youtube.com/shorts/Ab3dEf5GhIj?feature=share'))).toBe('YouTube');
    expect(socialSite(u('https://m.youtube.com/watch?v=Ab3dEf5GhIj&t=12'))).toBe('YouTube');
    expect(socialSite(u('https://www.youtube.com/shorts/short'))).toBeNull(); // not an 11-character id
    expect(socialSite(u('https://www.youtube.com/@cook'))).toBeNull();
    expect(socialSite(u('https://www.example-recipes.test/chili'))).toBeNull();
  });

  it('a social post read that the fetcher refuses throws FetchRefused (the import answers 400)', async () => {
    const refusing = {
      fetch: async () => {
        throw new FetchRefused('host_not_allowed');
      },
      fetchText: async () => {
        throw new FetchRefused('host_not_allowed');
      },
    } as unknown as PageFetcher;
    await expect(peekSocial('TikTok', u('https://vm.tiktok.com/ZMabc123/'), refusing, true)).rejects.toBeInstanceOf(FetchRefused);
    await expect(peekSocial('Instagram', u(IG_REEL), refusing, true)).rejects.toBeInstanceOf(FetchRefused);
  });
});

describe('caption text helpers', () => {
  it('finds recipe links in a caption, minus social and link-in-bio sites, in order without repeats', () => {
    expect(
      captionLinks(
        'Recipe: https://www.example-recipes.test/chili. Me: https://www.youtube.com/@cook, https://linktr.ee/cook (https://bit.ly/abc123) https://www.instagram.com/p/X/ https://tiktok.com/@a https://youtu.be/Ab3dEf5GhIj https://beacons.ai/cook https://www.example-recipes.test/chili',
      ),
    ).toEqual(['https://www.example-recipes.test/chili', 'https://bit.ly/abc123']);
    expect(captionLinks('no links here, only words')).toEqual([]);
  });

  it('reads meta tags with entities decoded, and oEmbed title and thumbnail', async () => {
    const meta = await metaTags('<meta property="og:description" content="a &quot;b&quot; &#x2022; c &amp; d"><meta name="twitter:title" content="t">');
    expect(meta.get('og:description')).toBe('a "b" • c & d');
    expect(meta.get('twitter:title')).toBe('t');
    expect(oembedOf('{"title":"Soup  ","thumbnail_url":"https://p.example.test/x.jpeg"}')).toEqual({ title: 'Soup', thumbnail: 'https://p.example.test/x.jpeg' });
    expect(oembedOf('not json')).toEqual({ title: null, thumbnail: null });
  });
});

describe('fetch limits on social fetches', () => {
  it('allows only http(s) on ports 80 and 443, with no credentials, IP literals or local names', () => {
    for (const bad of [
      'ftp://www.youtube.com/watch?v=Ab3dEf5GhIj',
      'file:///etc/passwd',
      'https://www.youtube.com:8443/watch?v=Ab3dEf5GhIj',
      'https://user:pw@www.youtube.com/watch?v=Ab3dEf5GhIj',
      'http://192.168.1.2/watch',
      'http://[::1]/watch',
      'https://localhost/watch',
      'https://printer.local/watch',
    ]) {
      expect(() => checkFetchUrl(bad), bad).toThrow(FetchRefused);
    }
    expect(checkFetchUrl('https://www.youtube.com/watch?v=Ab3dEf5GhIj').hostname).toBe('www.youtube.com');
    expect(checkFetchUrl('http://www.example-recipes.test:80/chili').toString()).toBe('http://www.example-recipes.test/chili');
  });

  it('caps a social page at 2 MB: a larger body is refused, not read', async () => {
    const big = (async () => new Response('x'.repeat(MAX_PAGE_BYTES + 1), { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch;
    await expect(new FetchPageFetcher(big).fetchText(YT_DESC, { accept: 'text/html' })).rejects.toThrow(FetchRefused);
    await expect(new FetchPageFetcher(big).postJson('https://www.youtube.com/youtubei/v1/player', {}, { accept: 'application/json' })).rejects.toThrow(
      FetchRefused,
    );
  });

  it('a recipe photo over 5 MB is dropped (the import still works without it)', async () => {
    const big = (async () => new Response('x'.repeat(MAX_IMAGE_BYTES + 1), { status: 200, headers: { 'content-type': 'image/jpeg' } })) as typeof fetch;
    expect(await new FetchPageFetcher(big).fetchImage('https://www.example-recipes.test/photo.jpg')).toBeNull();
  });

  it('a redirect to an address we refuse is refused, not followed; a POST is not followed at all', async () => {
    const toLocal = (async (input: RequestInfo | URL) =>
      String(input) === 'https://vm.tiktok.com/ZMabc123/'
        ? new Response(null, { status: 302, headers: { location: 'http://localhost/x' } })
        : new Response('ok', { status: 200 })) as typeof fetch;
    await expect(new FetchPageFetcher(toLocal).fetchText('https://vm.tiktok.com/ZMabc123/', { accept: 'text/html' })).rejects.toBeInstanceOf(FetchRefused);

    const redirects = (async () => new Response(null, { status: 302, headers: { location: 'https://www.tiktok.com/@a/video/1' } })) as typeof fetch;
    const r = await new FetchPageFetcher(redirects).postJson('https://www.youtube.com/youtubei/v1/player', {}, { accept: 'application/json' });
    expect(r.status).toBe(302);
  });

  it('sends the caller user agent and headers on every hop, follows a redirect, and re-checks the target', async () => {
    const seen: { url: string; ua: string; cookie: string; lang: string }[] = [];
    const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen.push({ url: String(input), ua: h.get('user-agent') ?? '', cookie: h.get('cookie') ?? '', lang: h.get('accept-language') ?? '' });
      if (String(input) === 'https://vm.tiktok.com/ZMabc123/') {
        return new Response(null, { status: 301, headers: { location: 'https://www.tiktok.com/@a/video/1' } });
      }
      return new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    const r = await new FetchPageFetcher(fake).fetchText('https://vm.tiktok.com/ZMabc123/', {
      accept: 'text/html',
      userAgent: 'UA-X',
      headers: { 'accept-language': 'en', cookie: 'CONSENT=YES+1' },
    });
    expect(r).toMatchObject({ url: 'https://www.tiktok.com/@a/video/1', status: 200, body: '<html>ok</html>' });
    expect(seen).toEqual([
      { url: 'https://vm.tiktok.com/ZMabc123/', ua: 'UA-X', cookie: 'CONSENT=YES+1', lang: 'en' },
      { url: 'https://www.tiktok.com/@a/video/1', ua: 'UA-X', cookie: 'CONSENT=YES+1', lang: 'en' },
    ]);
    await expect(new FetchPageFetcher(fake).fetchText('http://localhost/x', { accept: 'text/html' })).rejects.toBeInstanceOf(FetchRefused);
  });

  it('POSTs the JSON body with the caller user agent, and refuses a URL we must not request', async () => {
    let seen: { method?: string; body?: string; ct: string; ua: string } | undefined;
    const fake = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen = { method: init?.method, body: String(init?.body), ct: h.get('content-type') ?? '', ua: h.get('user-agent') ?? '' };
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const r = await new FetchPageFetcher(fake).postJson(
      'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      { videoId: 'Ab3dEf5GhIj' },
      { accept: 'application/json', userAgent: 'UA-Y' },
    );
    expect(r).toMatchObject({ status: 200, body: '{"ok":true}' });
    expect(seen).toEqual({ method: 'POST', body: '{"videoId":"Ab3dEf5GhIj"}', ct: 'application/json', ua: 'UA-Y' });
    await expect(new FetchPageFetcher(fake).postJson('http://localhost/x', {}, { accept: 'application/json' })).rejects.toBeInstanceOf(FetchRefused);
  });
});

describe('POST /api/import/url: links that are not posts, and the answer', () => {
  it('a social site link that is not a post is read as a recipe page, and fails there', async () => {
    expect(await as.json(await as.post('/api/import/url', { url: 'https://www.instagram.com/everylastbite/' }))).toMatchObject({
      error: 'fetch_failed',
      status: 404,
    });
    expect(await as.json(await as.post('/api/import/url', { url: 'https://www.youtube.com/@cook' }))).toMatchObject({ error: 'fetch_failed', status: 404 });
  });

  it('every social import says how it was read: a strategy string, and recipe_page (null, or the recipe page)', async () => {
    for (const url of [IG_REEL, TIKTOK, YT_DESC]) {
      const res = await as.post('/api/import/url', { url });
      expect(res.status).toBe(201);
      const d = await as.json<Draft & { strategy: string; recipe_page: string | null }>(res);
      expect(typeof d.strategy).toBe('string');
      expect(d.strategy.length).toBeGreaterThan(0);
      expect(d.recipe_page).toBeNull();
    }
  });

  it('logs the steps and lengths of a social import, never the caption or the pasted text', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await as.post('/api/import/url', { url: IG_EMBED_RECIPE });
    await as.post('/api/import/url', { url: IG_LOGIN, text: 'Weeknight chili for the whole family, the full recipe is at https://www.example-recipes.test/chili.' });
    const logged = log.mock.calls.flat().join('\n');
    expect(logged).toContain('import social instagram');
    expect(logged).toContain('strategy=instagram-embed>recipe-link');
    expect(logged).toContain('strategy=pasted>recipe-link');
    expect(logged).not.toMatch(/Weeknight|garlic|Creamy|example-recipes\.test\/chili/);
  });

  it('asks for the caption when a TikTok caption has no recipe, and saves no draft', async () => {
    const before = (await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length;
    const res = await as.post('/api/import/url', { url: TIKTOK_VLOG });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed', source_url: TIKTOK_VLOG, source_site: 'TikTok' });
    expect((await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length).toBe(before);
  });

  it('asks for the caption when a pasted caption has no recipe in it', async () => {
    const res = await as.post('/api/import/url', { url: IG_LOGIN, text: 'Lovely sunset walk with the kids on the beach today, so much fun.' });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed', source_url: IG_LOGIN, source_site: 'Instagram' });
  });

  it('leaves text alone for a recipe page: the page JSON-LD is read instead', async () => {
    const pasted = 'Some long text that was on the clipboard and is not the recipe at all, really.';
    const d = await as.json<Draft & { strategy: string }>(await as.post('/api/import/url', { url: 'https://www.example-recipes.test/chili', text: pasted }));
    expect(d.draft).toMatchObject({ title: 'Weeknight Turkey Chili', source_site: 'example-recipes.test' });
    expect(d.strategy).toBe('jsonld');
  });

  it('validates the text length limit on the body', async () => {
    expect((await as.post('/api/import/url', { url: IG_LOGIN, text: 'x'.repeat(20001) })).status).toBe(400);
  });
});
