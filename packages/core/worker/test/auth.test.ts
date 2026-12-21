import { beforeEach, describe, expect, it } from 'vitest';
import { linkTokenHash } from '../src/auth/tokens.ts';
import { householdTag } from '../src/household/id.ts';
import { anonRequest, env, frontFetch, PRODUCTION, signedInRequest, workerFetch } from './helpers.ts';
import { cookieOf, freshIp, insertLink, jsonPost, linkUsedAt, lobbyRows, resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);

const form = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  workerFetch(path, {
    method: 'POST',
    body: new URLSearchParams(fields).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': freshIp(), ...headers },
  });

const sessionCount = async () => (await env.DB.prepare('select count(*) n from sessions').first<{ n: number }>())!.n;

describe('no session: only sign-in is reachable', () => {
  it('HTML, assets and API all refuse', async () => {
    for (const p of ['/calendar/week', '/pair/approve?code=123456', '/settings']) {
      const res = await anonRequest(p, { headers: { accept: 'text/html' } });
      expect([res.status, res.headers.get('location')], p).toEqual([302, `/signin?next=${encodeURIComponent(p)}`]);
    }
    expect((await anonRequest('/', { headers: { accept: 'text/html' } })).headers.get('location')).toBe('/signin');
    for (const p of ['/assets/app.js', '/sw.js', '/icons.svg', '/index.html', '/api/photos/file/display/x.webp', '/api/photos/albums', '/api/devices', '/api/qr?text=ABC123', '/api/auth/me']) {
      const res = await anonRequest(p);
      expect(res.status, p).toBe(401);
    }
    expect((await anonRequest('/api/devices/' + 'a'.repeat(64), { method: 'DELETE' })).status).toBe(401);
    expect((await anonRequest('/api/auth/pair/preview?code=123456')).status).toBe(401);
    expect((await jsonPost('/api/auth/pair/approve', { code: '123456', kind: 'phone' })).status).toBe(401);
  });
});

describe('email sign-in follows the mailer', () => {
  it('is offered in local dev (the console mailer), and gone with MAILER=none (self-hosted default)', async () => {
    const local = await (await anonRequest('/signin', { headers: { accept: 'text/html' } })).text();
    expect(local).toContain('Email me a code');
    const off = frontFetch({ MAILER: 'none' });
    const page = await (await off(new Request('http://localhost/signin', { headers: { accept: 'text/html' } }))).text();
    expect(page).not.toContain('type="email"');
    const start = await off(new Request('http://localhost/api/auth/email/start', { method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: '{"email":"morgan@example.com"}' }));
    expect(start.status).toBe(404);
  });
});

describe('sign-in page', () => {
  it('offers another signed-in device, the email form in local dev, and no-store', async () => {
    const res = await anonRequest('/signin', { headers: { accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(html).toContain('href="/signin/device"');
    expect(html).toContain('Use another signed-in device');
    expect(html).toContain('type="email"');
  });
});

describe('recovery link (npm run signin-link)', () => {
  it('GET shows the member without consuming the link; POST signs in as a 30-day phone, once', async () => {
    const token = await insertLink('morgan');
    const page = await anonRequest(`/signin/link?t=${token}`, { headers: { accept: 'text/html' } });
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    const html = await page.text();
    expect(html).toContain('Sign in as Morgan');
    expect(html).toContain(`value="${token}"`);
    // link previewers and prefetchers only ever GET
    await anonRequest(`/signin/link?t=${token}`);
    expect(await linkUsedAt(token)).toBeNull();

    const res = await form('/signin/link', { t: token });
    expect([res.status, res.headers.get('location')]).toEqual([303, '/']);
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/^session=home\.[0-9a-f]{16}\.[0-9a-f]{64}/);
    expect(set).toContain('Max-Age=2592000'); // 30 days
    const me = await (await workerFetch('/api/auth/me', { headers: { cookie: cookieOf(res, 'session')! } })).json();
    expect(me).toMatchObject({ kind: 'phone', member_id: 'morgan' });
    expect(await linkUsedAt(token)).toBeGreaterThan(0);

    const again = await form('/signin/link', { t: token });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain('already used');
    expect(await sessionCount()).toBe(1);
  });

  it('expired and already-used links fail, and create no session', async () => {
    const expired = await insertLink('morgan', { ttl_ms: -1 });
    const used = await insertLink('morgan', { used: true });
    for (const t of [expired, used]) {
      expect((await anonRequest(`/signin/link?t=${t}`, { headers: { accept: 'text/html' } })).status).toBe(400);
      expect((await form('/signin/link', { t })).status).toBe(400);
    }
    expect(await sessionCount()).toBe(0);
  });

  it('refuses kids and unknown members, and does not consume their links', async () => {
    const kid = await insertLink('nora');
    const stranger = await insertLink('nobody');
    for (const t of [kid, stranger]) {
      expect((await anonRequest(`/signin/link?t=${t}`, { headers: { accept: 'text/html' } })).status).toBe(400);
      expect((await form('/signin/link', { t })).status).toBe(400);
      expect(await linkUsedAt(t)).toBeNull();
    }
    expect(await sessionCount()).toBe(0);
  });

  it('refuses malformed tokens and posts from another origin, without consuming', async () => {
    const token = await insertLink('jamie');
    expect((await anonRequest('/signin/link?t=abc', { headers: { accept: 'text/html' } })).status).toBe(400);
    expect((await form('/signin/link', { t: 'abc' })).status).toBe(400);
    expect((await form('/signin/link', { t: token }, { origin: 'https://evil.example' })).status).toBe(400);
    expect(await linkUsedAt(token)).toBeNull();
    expect(await sessionCount()).toBe(0);
  });

  it('stores only the HMAC of the token, under SESSION_KEY (never the token, never a plain hash)', async () => {
    const token = await insertLink('morgan');
    const rows = await lobbyRows<{ token_hash: string }>('SELECT token_hash FROM signin_links');
    expect(rows).toEqual([{ token_hash: await linkTokenHash(token, env.SESSION_KEY) }]);
    expect(rows[0]!.token_hash).not.toBe(token);
    expect(await linkTokenHash('abc', 'key-one')).not.toBe(await linkTokenHash('abc', 'key-two'));
    expect(rows[0]!.token_hash).not.toBe(await linkTokenHash(token, 'another-key'));
  });
});

describe('cookie flags', () => {
  it('production over https: __Host-session, Secure, HttpOnly, Lax, Path=/, no Domain', async () => {
    const token = await insertLink('jamie');
    // production settings: the front runs with them (the Worker's own bindings are local)
    const res = await frontFetch(PRODUCTION)(
      new Request('https://home.example/signin/link', {
        method: 'POST',
        headers: { origin: 'https://home.example', 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': freshIp() },
        body: new URLSearchParams({ t: token }).toString(),
      }),
    );
    expect(res.status).toBe(303);
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/^__Host-session=/);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(set).toContain(flag);
    expect(set).not.toContain('Domain');
  });
});

describe('sessions', () => {
  it('stores no token in plaintext', async () => {
    const as = await signedInRequest('morgan');
    const token = as.cookie.split('=')[1]!;
    const rows = (await env.DB.prepare('select id v from sessions').all<{ v: string }>()).results;
    expect(rows.some((r) => r.v === token)).toBe(false);
    const pending = await lobbyRows<{ v: string }>('SELECT secret_hash v FROM pairings UNION ALL SELECT token_hash v FROM signin_links');
    expect(pending.some((r) => r.v === token)).toBe(false);
  });

  it('slides the expiry on use and expired sessions are rejected', async () => {
    await env.DB.prepare('delete from sessions').run();
    const as = await signedInRequest('morgan');
    await env.DB.prepare('update sessions set last_seen_at = last_seen_at - 3600000, expires_at = ? ').bind(Date.now() + 1000).run();
    expect((await as.get('/api/auth/me')).status).toBe(200);
    const row = await env.DB.prepare('select expires_at from sessions').first<{ expires_at: number }>();
    expect(row!.expires_at).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await env.DB.prepare('update sessions set expires_at = 1').run();
    expect((await as.get('/api/auth/me')).status).toBe(401);
  });

  it('GET /api/auth/google/start is a 404 with the mock identity provider', async () => {
    expect((await anonRequest('/api/auth/google/start')).status).toBe(404);
  });
});

describe('credentials carry the household tag', () => {
  it('a session whose tag is forged is refused before any household object is reached', async () => {
    const as = await signedInRequest('morgan');
    const [id, tag, token] = as.cookie.slice('session='.length).split('.') as [string, string, string];
    const forged = `${id}.${'0'.repeat(tag.length)}.${token}`;
    expect((await workerFetch('/api/auth/me', { headers: { cookie: `session=${forged}` } })).status).toBe(401);
  });

  it('a correctly tagged credential for another household does not open this household', async () => {
    const as = await signedInRequest('morgan');
    const token = as.cookie.split('.').pop()!;
    const other = `demo.${await householdTag('demo', env.SESSION_KEY)}.${token}`;
    // the demo household is not set up on this Worker: its object refuses, so the credential opens nothing
    const res = await workerFetch('/api/auth/me', { headers: { cookie: `session=${other}` } });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'household_not_set_up' });
  });
});
