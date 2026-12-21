import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url } from '../src/lib/crypto.ts';
import { anonRequest, frontFetch, signedInRequest, workerFetch } from './helpers.ts';
import { cookieOf, freshIp, insertLink, resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);

const UA_LAPTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const WANT = '/recipes/add?url=https%3A%2F%2Fexample.com%2Frecipe';
const enc = encodeURIComponent;

describe('next: the dev sign-in (ENV=local)', () => {
  it('returns the validated next for the page to go to', async () => {
    const res = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'morgan', next: WANT }) });
    expect(await res.json()).toMatchObject({ ok: true, next: WANT });
  });

  it('falls back to "/" for an unsafe or missing next', async () => {
    for (const next of ['//evil.com', 'https://evil.com', '/api/devices', '/signin', '/pair']) {
      const res = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'morgan', next }) });
      expect(((await res.json()) as { next: string }).next, next).toBe('/');
    }
    const none = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'morgan' }) });
    expect(((await none.json()) as { next: string }).next).toBe('/');
  });

  it('the sign-in page puts next on the dev buttons and on the other sign-in links', async () => {
    const page = await (await anonRequest(`/signin?next=${enc(WANT)}`, { headers: { accept: 'text/html' } })).text();
    expect(page).toContain(`data-next="${WANT}"`);
    expect(page).toContain(`href="/signin/device?next=${enc(WANT)}"`);
  });

  it('the sign-in page drops an unsafe next', async () => {
    const page = await (await anonRequest('/signin?next=//evil.com', { headers: { accept: 'text/html' } })).text();
    expect(page).toContain('data-next="/"');
    expect(page).toContain('href="/signin/device"');
    expect(page).not.toContain('evil.com');
  });
});

describe('next: signed-in visitors to the sign-in pages', () => {
  it('/signin?next and /signin/device?next go to next; without next, to "/"', async () => {
    const morgan = await signedInRequest('morgan');
    const html = { headers: { accept: 'text/html' } };
    expect((await morgan.get(`/signin?next=${enc(WANT)}`, html)).headers.get('location')).toBe(WANT);
    expect((await morgan.get(`/signin?next=${enc('//evil.com')}`, html)).headers.get('location')).toBe('/');
    expect((await morgan.get(`/signin/device?next=${enc(WANT)}`, html)).headers.get('location')).toBe(WANT);
    expect((await morgan.get('/signin', html)).headers.get('location')).toBe('/');
  });
});

describe('next: another signed-in device (/signin/device)', () => {
  it('the new device claims next after approval', async () => {
    const res = await workerFetch(`/signin/device?next=${enc(WANT)}`, { headers: { accept: 'text/html', 'cf-connecting-ip': freshIp(), 'user-agent': UA_LAPTOP } });
    const m = (await res.text()).match(/id="pair-code"[^>]*>(\d{3})<span class="gap"> <\/span>(\d{3})/)!;
    const cookie = cookieOf(res, 'pair')!;
    const morgan = await signedInRequest('morgan');
    expect((await morgan.post('/api/auth/pair/approve', { code: m[1] + m[2], kind: 'phone' })).status).toBe(200);
    const claim = await workerFetch('/api/auth/pair/claim', { method: 'POST', body: '{}', headers: { cookie, 'cf-connecting-ip': freshIp() } });
    expect(await claim.json()).toEqual({ ok: true, next: WANT });
  });

  it('a frame from /pair claims "/", whatever it was given', async () => {
    const res = await workerFetch(`/pair?next=${enc(WANT)}`, { headers: { accept: 'text/html', 'cf-connecting-ip': freshIp() } });
    const m = (await res.text()).match(/id="pair-code"[^>]*>(\d{3})<span class="gap"> <\/span>(\d{3})/)!;
    const cookie = cookieOf(res, 'pair')!;
    const morgan = await signedInRequest('morgan');
    expect((await morgan.post('/api/auth/pair/approve', { code: m[1] + m[2], kind: 'frame', device_name: 'Hall' })).status).toBe(200);
    const claim = await workerFetch('/api/auth/pair/claim', { method: 'POST', body: '{}', headers: { cookie, 'cf-connecting-ip': freshIp() } });
    expect(await claim.json()).toEqual({ ok: true, next: '/' });
  });

  it('the "Back to sign-in" link keeps next', async () => {
    const res = await workerFetch(`/signin/device?next=${enc(WANT)}`, { headers: { accept: 'text/html', 'cf-connecting-ip': freshIp() } });
    expect(await res.text()).toContain(`href="/signin?next=${enc(WANT)}"`);
  });
});

describe('next: recovery link (/signin/link)', () => {
  const form = (fields: Record<string, string>) =>
    workerFetch('/signin/link', { method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': freshIp() } });

  it('keeps next through the page and the POST', async () => {
    const token = await insertLink('morgan');
    const page = await (await anonRequest(`/signin/link?t=${token}&next=${enc(WANT)}`, { headers: { accept: 'text/html' } })).text();
    expect(page).toContain(`name="next" value="${WANT}"`);
    const res = await form({ t: token, next: WANT });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(WANT);
  });

  it('falls back to "/" for an unsafe next, and without next', async () => {
    const a = await insertLink('morgan');
    expect((await form({ t: a, next: '//evil.com' })).headers.get('location')).toBe('/');
    const b = await insertLink('jamie');
    expect((await form({ t: b })).headers.get('location')).toBe('/');
  });
});

describe('next: Google sign-in', () => {
  const CLIENT = 'client-123.apps.googleusercontent.com';
  // the front with Google sign-in configured (the test Worker's own bindings have none)
  const google = frontFetch({ IDENTITY_PROVIDER: 'google', GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: 's' });
  const run = (path: string, init: RequestInit = {}) => google(new Request(`http://localhost${path}`, { redirect: 'manual', ...init }));

  async function signingKey() {
    const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = { ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey), kid: 'kn', alg: 'RS256', use: 'sig' };
    return { priv: pair.privateKey, jwk };
  }

  /** Starts Google sign-in from /api/auth/google/start?next=..., then answers Google's token exchange with a valid ID token. */
  async function googleCallbackFor(next: string | undefined) {
    const start = await run(`/api/auth/google/start${next === undefined ? '' : `?next=${enc(next)}`}`);
    const auth = new URL(start.headers.get('location')!);
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    const key = await signingKey();
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: 'https://accounts.google.com', aud: CLIENT, exp: now + 600, iat: now - 10, nonce: auth.searchParams.get('nonce'), email: 'morgan@example.com', email_verified: true };
    const h = toBase64Url(JSON.stringify({ alg: 'RS256', kid: 'kn' }));
    const p = toBase64Url(JSON.stringify(claims));
    const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.priv, new TextEncoder().encode(`${h}.${p}`)));
    const idToken = `${h}.${p}.${toBase64Url(sig)}`;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/token') ? Response.json({ id_token: idToken }) : Response.json({ keys: [key.jwk] }),
    );
    try {
      return await run(`/api/auth/google/callback?state=${auth.searchParams.get('state')}&code=x`, { headers: { cookie } });
    } finally {
      spy.mockRestore();
    }
  }

  it('after the callback, goes to the next it started with', async () => {
    const res = await googleCallbackFor(WANT);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(WANT);
    expect(res.headers.get('set-cookie')).toMatch(/^oauth=;|session=home\.[0-9a-f]{16}\.[0-9a-f]{64}/);
  });

  it('an unsafe next starts at "/" after the callback', async () => {
    expect((await googleCallbackFor('https://evil.com/x')).headers.get('location')).toBe('/');
    expect((await googleCallbackFor(undefined)).headers.get('location')).toBe('/');
  });

  it('a failed callback keeps next on the sign-in page; a tampered cookie carries no next', async () => {
    const start = await run(`/api/auth/google/start?next=${enc(WANT)}`);
    const state = new URL(start.headers.get('location')!).searchParams.get('state');
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    // the cookie is valid (so its next is trusted) but Google sent no code
    const res = await run(`/api/auth/google/callback?state=${state}`, { headers: { cookie } });
    expect(res.headers.get('location')).toBe(`/signin?next=${enc(WANT)}&error=google`);
    // Change a signature character that always carries bits: overwriting the last two can leave the same bytes.
    const bad = cookie.slice(0, -5) + (cookie.at(-5) === 'a' ? 'b' : 'a') + cookie.slice(-4);
    const tampered = await run(`/api/auth/google/callback?state=${state}`, { headers: { cookie: bad } });
    expect(tampered.headers.get('location')).toBe('/signin?error=google');
  });
});
