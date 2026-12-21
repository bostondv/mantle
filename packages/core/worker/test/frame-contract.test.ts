import { beforeEach, describe, expect, it } from 'vitest';
import { AUTH_CSS } from '../src/auth/assets.ts';
import { MEMBER_COLOURS } from '../src/household/create.ts';
import { anonRequest, signedInRequest } from './helpers.ts';
import { cookieOf, freshIp, insertLink, jsonPost, mailFor, resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);

// the wall frame's WebView adds MantleFrame/1 to its user agent (apps/frame MainActivity)
const FRAME_UA = 'Mozilla/5.0 (Linux; Android 10; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/113.0.5672.63 Mobile Safari/537.36 MantleFrame/1';
const LAPTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

const page = (path: string, extra: Record<string, string> = {}) => anonRequest(path, { headers: { accept: 'text/html', ...extra } });

describe('the frame contract: every auth page links the shared stylesheet and script', () => {
  it('sign-in, device, pair, join, member link, code and one-tap link pages all carry /auth.css and /auth.js', async () => {
    const morgan = await signedInRequest('morgan');
    const created = await morgan.post('/api/household/invites', { name: 'Frame Robin', color: MEMBER_COLOURS[0] });
    const { url } = (await created.json()) as { url: string };
    const joinToken = new URL(url).searchParams.get('t')!;
    const memberLink = await insertLink('jamie');

    const asked = await jsonPost('/api/auth/email/start', { email: 'morgan@example.com' }, { 'cf-connecting-ip': freshIp() });
    const browser = cookieOf(asked, 'signin')!;
    const { token: oneTap } = await mailFor('morgan@example.com');

    const pages: [string, Record<string, string>?][] = [
      ['/signin'],
      ['/signin/device'],
      ['/pair', { 'user-agent': FRAME_UA }],
      [`/join?t=${joinToken}`],
      [`/signin/link?t=${memberLink}`],
      ['/signin/code', { cookie: browser }],
      [`/signin/code?t=${oneTap}`],
    ];
    for (const [path, headers] of pages) {
      const res = await page(path, headers);
      expect(res.status, path).toBe(200);
      const html = await res.text();
      expect(html, path).toContain('href="/auth.css"');
      expect(html, path).toContain('src="/auth.js"');
    }
  });

  it('the stylesheet and the script are served as CSS and JavaScript', async () => {
    const css = await anonRequest('/auth.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    const js = await anonRequest('/auth.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
  });

  it('the stylesheet stays inside the frame budget (Chrome 106): no color-mix, backdrop-filter, dvh, :popover or hex colours with alpha', () => {
    expect(AUTH_CSS).not.toMatch(/color-mix|backdrop-filter|\bdvh\b|:popover|subgrid/);
    expect(AUTH_CSS).not.toMatch(/#[0-9a-fA-F]{4}\b|#[0-9a-fA-F]{8}\b/);
  });
});

describe('the wall frame that is not signed in', () => {
  it('a document request from the frame goes to /pair; a browser goes to sign-in with next', async () => {
    const frame = await page('/settings', { 'user-agent': FRAME_UA });
    expect([frame.status, frame.headers.get('location')]).toEqual([302, '/pair']);
    const browser = await page('/settings', { 'user-agent': LAPTOP_UA });
    expect(browser.headers.get('location')).toBe('/signin?next=%2Fsettings');
  });

  it('the pair page itself is served to the frame, not redirected', async () => {
    const res = await page('/pair', { 'user-agent': FRAME_UA });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('href="/auth.css"');
  });
});
