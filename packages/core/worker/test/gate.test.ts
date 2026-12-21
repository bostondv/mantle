import { describe, expect, it } from 'vitest';
import { isPublicPath } from '../src/auth/gate.ts';
import { anonRequest, env, frontFetch, PRODUCTION, signedInRequest } from './helpers.ts';

describe('auth gate', () => {
  it('rejects /api/* without a session with 401 JSON', async () => {
    for (const p of ['/api/household', '/api/today', '/api/photos/file/display/x.webp', '/api/nope']) {
      const res = await anonRequest(p);
      expect(res.status, p).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('redirects HTML navigations to /signin, with next = the wanted path and query (none for "/")', async () => {
    for (const p of ['/calendar/week', '/recipes/abc', '/pair/approve']) {
      const res = await anonRequest(p, { headers: { accept: 'text/html,application/xhtml+xml' } });
      expect(res.status, p).toBe(302);
      expect(res.headers.get('location')).toBe(`/signin?next=${encodeURIComponent(p)}`);
    }
    const home = await anonRequest('/', { headers: { accept: 'text/html' } });
    expect(home.headers.get('location')).toBe('/signin');
  });

  it('carries the query of the wanted page, so a shared recipe link comes back intact', async () => {
    const want = '/recipes/add?url=https%3A%2F%2Fexample.com%2Fx';
    const res = await anonRequest(want, { headers: { accept: 'text/html' } });
    expect(res.headers.get('location')).toBe(`/signin?next=${encodeURIComponent(want)}`);
  });

  it('never makes next point at the API or the sign-in pages', async () => {
    const page = await anonRequest('/signin/email?x=1', { headers: { accept: 'text/html' } });
    expect(page.headers.get('location')).toBe('/signin');
    const api = await anonRequest('/api/devices', { headers: { accept: 'text/html' } });
    expect(api.status).toBe(401);
  });

  it('blocks assets (non-HTML requests) without a session', async () => {
    for (const p of ['/assets/app.js', '/icons.svg', '/sw.js', '/index.html']) {
      const res = await anonRequest(p);
      expect(res.status, p).toBe(401);
    }
  });

  it('lets the web app manifest and app icons through without a session', () => {
    for (const p of ['/manifest.webmanifest', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png']) {
      expect(isPublicPath(p), p).toBe(true);
    }
    expect(isPublicPath('/icons.svg')).toBe(false);
  });

  it('serves the sign-in page, its assets, and fonts-path without a session', async () => {
    const page = await anonRequest('/signin', { headers: { accept: 'text/html' } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Sign in as Morgan');
    expect(html).toContain('Sign in as Jamie');
    expect(html).not.toContain('Nora'); // kids do not sign in
    expect((await anonRequest('/auth.css')).status).toBe(200);
    expect((await anonRequest('/auth.js')).status).toBe(200);
    expect((await anonRequest('/pair', { headers: { accept: 'text/html' } })).status).toBe(200);
    // font and favicon paths pass the gate (they then fall through to the assets binding)
    const font = await anonRequest('/fonts/figtree-latin-400-normal.woff2');
    expect(font.status).not.toBe(401);
  });

  it('refuses the dev sign-in outside ENV=local', async () => {
    // the front with production settings (the Worker's bindings are local): the dev sign-in is the front's route
    const res = await frontFetch(PRODUCTION)(
      new Request('http://localhost/api/auth/dev-signin', {
        method: 'POST',
        headers: { origin: 'http://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ member_id: 'morgan' }),
      }),
    );
    expect(res.status).toBe(404);
    const page = await frontFetch(PRODUCTION)(new Request('http://localhost/signin'));
    expect(await page.text()).not.toContain('Sign in as');
  });
});

describe('dev sign-in', () => {
  it('creates a session, then /api/household works and has no clock drift', async () => {
    const as = await signedInRequest('morgan');
    expect(as.cookie).toMatch(/^session=home\.[0-9a-f]{16}\.[0-9a-f]{64}$/); // plain name over http in ENV=local; the household, then the token
    const res = await as.get('/api/household');
    expect(res.status).toBe(200);
    const body = await as.json<{ members: { id: string }[]; clock: { now: number; fixed: boolean } }>(res);
    expect(body.members.map((m) => m.id)).toEqual(['morgan', 'jamie', 'nora', 'felix']);
    expect(body.clock.fixed).toBe(true);
    expect(new Date(body.clock.now).toISOString()).toBe('2026-10-12T19:20:00.000Z');
    const me = await as.json<{ kind: string; member_id: string }>(await as.get('/api/auth/me'));
    expect(me).toMatchObject({ kind: 'phone', member_id: 'morgan' });
  });

  it('stores only a hash of the session token', async () => {
    const as = await signedInRequest('jamie');
    const token = as.cookie.split('=')[1]!;
    const rows = (await env.DB.prepare('select id from sessions').all<{ id: string }>()).results;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.id === token)).toBe(false);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.id))).toBe(true);
  });

  it('signs out and the old cookie stops working', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.post('/api/auth/signout')).status).toBe(200);
    expect((await as.get('/api/household')).status).toBe(401);
  });

  it('rejects unknown members and kids', async () => {
    const res = await (await import('./helpers.ts')).workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'nora' }) });
    expect(res.status).toBe(400);
  });
});
