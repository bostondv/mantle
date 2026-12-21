import { describe, expect, it } from 'vitest';
import { exports } from 'cloudflare:workers';
import { createFront } from '../src/index.ts';
import { SingleDirectory } from '../src/tenancy.ts';
import { env, HOME, PRODUCTION, signedInRequest, workerFetch } from './helpers.ts';

// production bindings: the front's headers depend on them (see PRODUCTION for the provider choices)
const prodEnv = { ...env, ...PRODUCTION } as never;

describe('security headers', () => {
  it('are set on a public file served to a visitor with no household (the hosted front before sign-up)', async () => {
    // the assets binding answers with a fetched response, whose headers are immutable: the front must answer with a copy it can
    // set its headers on (a 500 "Can't modify immutable headers" before). Response.redirect is immutable the same way.
    const assets = { fetch: async () => Response.redirect('https://assets.example/manifest.webmanifest', 302) };
    const front = createFront({ fixedHousehold: null, directory: new SingleDirectory(async () => null) });
    const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
    const res = await front.fetch(new Request('https://home.example/manifest.webmanifest'), { ...env, ...PRODUCTION, ASSETS: assets } as never, ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('are present on API, page and redirect responses (strict CSP in production)', async () => {
    // the front with production settings: its headers are its own, so it is built here with them (the Worker's bindings are local)
    const front = createFront({ fixedHousehold: HOME });
    const prod = prodEnv;
    const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
    const res = await front.fetch(new Request('https://home.example/signin'), prod, ctx);
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    const api = await front.fetch(new Request('https://home.example/api/household'), prod, ctx);
    expect(api.status).toBe(401);
    expect(api.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('sends same-origin referrer policy on the server-rendered sign-in and pairing pages only', async () => {
    const worker = exports.default;
    for (const path of ['/signin', '/pair']) {
      const res = await worker.fetch(new Request(`https://home.example${path}`, { method: 'GET' }));
      expect(res.headers.get('referrer-policy'), path).toBe('same-origin');
    }
    const api = await worker.fetch(new Request('https://home.example/api/household'));
    expect(api.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('uses __Host-session on https / production', async () => {
    const worker = exports.default;
    const res = await worker.fetch(
      new Request('https://localhost/api/auth/dev-signin', {
        method: 'POST',
        headers: { origin: 'https://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ member_id: 'morgan' }),
      }),
    );
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^__Host-session=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
  });
});

describe('csrf', () => {
  it('rejects cross-origin and origin-less writes, and non-JSON bodies', async () => {
    const as = await signedInRequest('morgan');
    const post = (headers: Record<string, string>, body = '{}') =>
      workerFetch('/api/auth/signout', { method: 'POST', headers: { cookie: as.cookie, ...headers }, body });
    const evil = await post({ origin: 'https://evil.example', 'content-type': 'application/json' });
    expect(evil.status).toBe(403);
    // browsers always send Origin on cross-site POSTs; we also require it
    const noOrigin = await exports.default.fetch(new Request('http://localhost/api/auth/signout', { method: 'POST', headers: { cookie: as.cookie, 'content-type': 'application/json' }, body: '{}' }));
    expect(noOrigin.status).toBe(403);
    const form = await post({ origin: 'http://localhost', 'content-type': 'application/x-www-form-urlencoded' }, 'a=b');
    expect([403, 415]).toContain(form.status);
    const text = await post({ origin: 'http://localhost', 'content-type': 'text/plain' }, 'x');
    expect([403, 415]).toContain(text.status);
    // session is still alive after all those rejections
    expect((await as.get('/api/household')).status).toBe(200);
  });

  it('rejects oversized bodies', async () => {
    const big = JSON.stringify({ member_id: 'a'.repeat(1_100_000) });
    const res = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: big });
    expect(res.status).toBe(413);
  });
});

describe('qr', () => {
  it('returns SVG for same-origin paths and short codes, refuses other sites', async () => {
    const as = await signedInRequest('morgan');
    const ok = await as.get('/api/qr?text=' + encodeURIComponent('/pair?code=123456'));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toContain('image/svg+xml');
    expect(await ok.text()).toContain('<svg');
    expect((await as.get('/api/qr?text=ABC123')).status).toBe(200);
    expect((await as.get('/api/qr?text=' + encodeURIComponent('https://evil.example/x'))).status).toBe(400);
    expect((await as.get('/api/qr')).status).toBe(400);
  });

  it("draws a recipe's original page by recipe id, never a URL from the query", async () => {
    const as = await signedInRequest('morgan');
    const made = (await (await as.post('/api/recipes', { title: 'Fajitas', steps: ['Cook.'], source_url: 'https://familykitchen.example/fajitas' })).json()) as { id: string };
    const ok = await as.get(`/api/qr?recipe=${made.id}`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('<svg');
    expect((await as.get('/api/qr?recipe=nope')).status).toBe(404);
  });
});
