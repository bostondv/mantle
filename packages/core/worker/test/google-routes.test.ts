import { Hono } from 'hono';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHORES_SYNC_KEYS } from '../src/chores/sync.ts';
import { loadSession } from '../src/auth/session.ts';
import { getDb } from '../src/db/index.ts';
import type { AppEnv } from '../src/env.ts';
import { decryptToken } from '../src/google/crypto.ts';
import { SCOPES } from '../src/google/oauth.ts';
import { connectionStatus, KEYS, readAccount } from '../src/google/store.ts';
import { loadHousehold } from '../src/household.ts';
import { pkceChallenge, toBase64Url, verifySigned } from '../src/lib/crypto.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { googleRoutes } from '../src/routes/google.ts';
import { connectAccount, empty, env, json, PRIMARY, resetGoogle, stubGoogle } from './google-fake.ts';
import { anonRequest, frameSignedIn, HOME, signedInRequest } from './helpers.ts';

/**
 * The Google routes on their own. The Worker mounts them at /api/google (index.ts); this app gives them the same
 * session and db middleware, so the tests need no change to the Worker's wiring.
 */
const app = new Hono<AppEnv>();
app.use('*', async (c, next) => {
  c.set('householdId', HOME);
  c.set('db', getDb(env.DB));
  c.set('session', await loadSession(c));
  c.set('household', (await loadHousehold(c.var.db))!);
  c.set('plan', SELF_ENTITLEMENTS);
  await next();
});
app.route('/api/google', googleRoutes);

/** A request to the Google routes carrying the given cookie header. */
async function call(cookie: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('cookie', cookie);
  if (init.method && init.method !== 'GET') {
    headers.set('origin', 'http://localhost');
    headers.set('content-type', 'application/json');
  }
  return await app.fetch(new Request(`http://localhost${path}`, { redirect: 'manual', ...init, headers }), env);
}

const OAUTH_COOKIE = 'fd_google_oauth';

/** Google's ID token: only the claims are read by the app (it arrives over TLS from the token endpoint). */
const idToken = (claims: Record<string, unknown>) => `${toBase64Url('{"alg":"none"}')}.${toBase64Url(JSON.stringify(claims))}.sig`;

/** Start the flow as the signed-in member and return the redirect and the state cookie. */
async function startConnect(sessionCookie: string) {
  const res = await call(sessionCookie, '/api/google/connect');
  const location = new URL(res.headers.get('location')!);
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  return { res, location, cookie };
}

beforeAll(() => {
  // the test bindings have no Google client; the routes read these from env at request time
  Object.assign(env, { GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret' });
});
afterEach(() => vi.restoreAllMocks());

describe('connect', () => {
  it('sends the member to Google consent with PKCE, offline access and the agreed scopes', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    const { res, location, cookie } = await startConnect(as.cookie);

    expect(res.status).toBe(302);
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location.searchParams.get('client_id')).toBe('test-client.apps.googleusercontent.com');
    expect(location.searchParams.get('redirect_uri')).toBe(`${env.PUBLIC_ORIGIN}/api/google/callback`);
    expect(location.searchParams.get('response_type')).toBe('code');
    expect(location.searchParams.get('scope')).toBe(SCOPES);
    expect(SCOPES).toBe(
      'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/drive.file',
    );
    expect(location.searchParams.get('access_type')).toBe('offline');
    expect(location.searchParams.get('prompt')).toBe('consent');
    expect(location.searchParams.get('include_granted_scopes')).toBe('true');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');

    // the state and PKCE verifier live in a signed cookie that only the callback can read
    const signed = cookie.slice(OAUTH_COOKIE.length + 1);
    const value = await verifySigned(signed, env.SESSION_KEY);
    const [state, verifier] = value!.split('.');
    expect(location.searchParams.get('state')).toBe(state);
    expect(location.searchParams.get('code_challenge')).toBe(await pkceChallenge(verifier!));
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(res.headers.get('set-cookie')).toMatch(/Path=\/api\/google\/callback/);
  });

  it('refuses a frame, which has no member', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    expect((await call(frame.cookie, '/api/google/connect')).status).toBe(403);
  });

  it('is not open without a session', async () => {
    expect((await anonRequest('/api/google/connect', { redirect: 'manual' })).status).toBe(401);
  });
});

describe('callback', () => {
  it('exchanges the code with the PKCE verifier, stores the sealed refresh token and returns to Settings', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    const { cookie, location } = await startConnect(as.cookie);
    const state = location.searchParams.get('state')!;

    const g = stubGoogle(() => undefined, {
      token: () =>
        json({
          access_token: 'at-first',
          expires_in: 3600,
          refresh_token: 'rt-new',
          scope: SCOPES,
          id_token: idToken({ email: 'Morgan@Example.com', email_verified: true }),
          token_type: 'Bearer',
        }),
    });
    const res = await call(`${as.cookie}; ${cookie}`, `/api/google/callback?code=auth-code-1&state=${state}`);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/settings/sync?google=connected');
    expect(res.headers.get('set-cookie')).toMatch(/fd_google_oauth=;/);

    const exchange = g.seen.find((s) => s.url.pathname === '/token')!;
    const form = new URLSearchParams(exchange.text);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('auth-code-1');
    expect(form.get('redirect_uri')).toBe(`${env.PUBLIC_ORIGIN}/api/google/callback`);
    const verifier = (await verifySigned(cookie.slice(OAUTH_COOKIE.length + 1), env.SESSION_KEY))!.split('.')[1]!;
    expect(form.get('code_verifier')).toBe(verifier);

    const account = await readAccount(env.CACHE, PRIMARY);
    expect(account?.email).toBe('morgan@example.com');
    expect(account?.scopes).toEqual(SCOPES.split(' '));
    expect(JSON.stringify(account)).not.toContain('rt-new');
    expect(await decryptToken(account!.refresh, env.SESSION_KEY)).toBe('rt-new');
  });

  it('rejects a state that does not match the cookie', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    const { cookie } = await startConnect(as.cookie);
    const g = stubGoogle(() => undefined);
    const res = await call(`${as.cookie}; ${cookie}`, '/api/google/callback?code=x&state=forged');
    expect(res.headers.get('location')).toBe('/settings/sync?google=error');
    expect(g.seen).toHaveLength(0);
    expect(await readAccount(env.CACHE, PRIMARY)).toBeNull();
  });

  it('rejects a callback with no state cookie', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    const res = await call(as.cookie, '/api/google/callback?code=x&state=abc');
    expect(res.headers.get('location')).toBe('/settings/sync?google=error');
  });

  it('reports a cancelled consent as denied', async () => {
    const as = await signedInRequest('morgan');
    const res = await call(as.cookie, '/api/google/callback?error=access_denied');
    expect(res.headers.get('location')).toBe('/settings/sync?google=denied');
  });

  it('stores nothing when Google returns no refresh token', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    const { cookie, location } = await startConnect(as.cookie);
    stubGoogle(() => undefined, { token: () => json({ access_token: 'a', expires_in: 3600, id_token: idToken({ email: 'morgan@example.com' }) }) });
    const res = await call(`${as.cookie}; ${cookie}`, `/api/google/callback?code=c&state=${location.searchParams.get('state')}`);
    expect(res.headers.get('location')).toBe('/settings/sync?google=error');
    expect(await readAccount(env.CACHE, PRIMARY)).toBeNull();
  });
});

describe('status, disconnect and lists', () => {
  it('status reports not connected, then the account, then the last backup', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    const none = { connected: false, email: null, scopes: [], connected_at: null, needs_reconnect: false };
    expect(await (await call(as.cookie, '/api/google/status')).json()).toEqual({
      available: true,
      me: none,
      household: { ...none, primary: 'morgan', last_backup: null, chores_sync: { last: null, error: null } },
    });
    await connectAccount('morgan@example.com');
    await env.CACHE.put(KEYS.backup, JSON.stringify({ at: 5, ok: true, file: 'family-dashboard-2026-10-12.json.gz', bytes: 9, removed: 0 }));
    const status = (await (await call(as.cookie, '/api/google/status')).json()) as { me: Record<string, unknown>; household: Record<string, unknown> };
    expect(status.me).toMatchObject({ connected: true, email: 'morgan@example.com' });
    expect(status.household).toMatchObject({ connected: true, email: 'morgan@example.com', primary: 'morgan' });
    expect(status.household.last_backup).toMatchObject({ ok: true, file: 'family-dashboard-2026-10-12.json.gz' });
  });

  it("status shows each adult their own connection, and the household the primary's", async () => {
    await resetGoogle();
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    const jamie = await signedInRequest('jamie');
    const morgan = await signedInRequest('morgan');
    const seen = async (cookie: string) =>
      (await (await call(cookie, '/api/google/status')).json()) as { me: { connected: boolean; email: string | null }; household: { connected: boolean; email: string | null } };
    expect(await seen(jamie.cookie)).toMatchObject({ me: { connected: true, email: 'jamie@example.com' }, household: { connected: false, email: null } });
    expect(await seen(morgan.cookie)).toMatchObject({ me: { connected: false }, household: { connected: false } });
    const frame = await frameSignedIn('Kitchen frame');
    expect(await seen(frame.cookie)).toMatchObject({ me: { connected: false }, household: { connected: false } });
  });

  it('status reports the chores sync for the chosen list: its last pass, and its error only for that list', async () => {
    await resetGoogle();
    await connectAccount('morgan@example.com');
    const as = await signedInRequest('morgan');
    const setList = async (list: string | null) => {
      await env.DB.prepare('UPDATE household_settings SET chores_list = ? WHERE id = 1').bind(list).run();
    };
    const chores = async () => ((await (await call(as.cookie, '/api/google/status')).json()) as { household: { chores_sync: unknown } }).household.chores_sync;
    await env.CACHE.put(CHORES_SYNC_KEYS.last, '1800000');
    await env.CACHE.put(CHORES_SYNC_KEYS.error, JSON.stringify({ list: 'L1', message: 'The chores list is gone', at: 1800000 }));
    try {
      await setList('L1');
      expect(await chores()).toEqual({ last: 1800000, error: 'The chores list is gone' });
      await setList('L2');
      expect(await chores()).toEqual({ last: 1800000, error: null });
      await setList(null);
      expect(await chores()).toEqual({ last: null, error: null });
    } finally {
      await setList(null);
      await env.CACHE.delete(CHORES_SYNC_KEYS.last);
      await env.CACHE.delete(CHORES_SYNC_KEYS.error);
    }
  });

  it('disconnect revokes the refresh token and forgets the account', async () => {
    await resetGoogle();
    await connectAccount('morgan@example.com', 'rt-to-revoke');
    const as = await signedInRequest('morgan');
    const g = stubGoogle(() => empty(200));
    const res = await call(as.cookie, '/api/google/disconnect', { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ me: { connected: false, email: null }, household: { connected: false } });

    const revoke = g.seen.find((s) => s.url.pathname === '/revoke')!;
    expect(revoke.url.origin).toBe('https://oauth2.googleapis.com');
    expect(new URLSearchParams(revoke.text).get('token')).toBe('rt-to-revoke');
    expect(await readAccount(env.CACHE, PRIMARY)).toBeNull();
    expect((await connectionStatus(env, PRIMARY)).connected).toBe(false);
  });

  it('calendars and task lists need a connected account', async () => {
    await resetGoogle();
    const as = await signedInRequest('morgan');
    expect((await call(as.cookie, '/api/google/calendars')).status).toBe(409);
    expect((await call(as.cookie, '/api/google/tasklists')).status).toBe(409);
  });

  it('lists writable calendars with their ids, for household.json', async () => {
    await resetGoogle();
    await connectAccount();
    const g = stubGoogle(() =>
      json({ items: [{ id: 'family@group.calendar.google.com', summary: 'Family', primary: false }, { id: 'morgan@example.com', summary: 'Morgan', primary: true }] }),
    );
    const as = await signedInRequest('morgan');
    const body = (await (await call(as.cookie, '/api/google/calendars')).json()) as { calendars: unknown[] };
    expect(body.calendars).toEqual([
      { id: 'family@group.calendar.google.com', title: 'Family', primary: false },
      { id: 'morgan@example.com', title: 'Morgan', primary: true },
    ]);
    expect(g.api()[0]!.url.searchParams.get('minAccessRole')).toBe('writer');
  });

  it('lists task lists by id and title', async () => {
    await resetGoogle();
    await connectAccount();
    stubGoogle(() => json({ items: [{ id: 'L1', title: 'Groceries' }] }));
    const as = await signedInRequest('morgan');
    expect(await (await call(as.cookie, '/api/google/tasklists')).json()).toEqual({ tasklists: [{ id: 'L1', title: 'Groceries' }] });
  });
});


describe('per-member connections', () => {
  it('connects the calling adult: the state cookie names them, and the callback stores under them only', async () => {
    await resetGoogle();
    const jamie = await signedInRequest('jamie');
    const { cookie, location } = await startConnect(jamie.cookie);
    const value = (await verifySigned(cookie.slice(OAUTH_COOKIE.length + 1), env.SESSION_KEY))!;
    expect(value.split('.')[2]).toBe('jamie');

    stubGoogle(() => undefined, {
      token: () => json({ access_token: 'at-a', expires_in: 3600, refresh_token: 'rt-jamie', id_token: idToken({ email: 'Jamie@Example.com' }) }),
    });
    const res = await call(`${jamie.cookie}; ${cookie}`, `/api/google/callback?code=c&state=${location.searchParams.get('state')}`);
    expect(res.headers.get('location')).toBe('/settings/sync?google=connected');
    expect(await readAccount(env.CACHE, { member: 'jamie', primary: 'morgan' })).toMatchObject({ email: 'jamie@example.com' });
    expect(await readAccount(env.CACHE, { member: 'morgan', primary: 'morgan' })).toBeNull();
  });

  it("refuses a callback finished by another adult than the one who started it", async () => {
    await resetGoogle();
    const jamie = await signedInRequest('jamie');
    const morgan = await signedInRequest('morgan');
    const { cookie, location } = await startConnect(jamie.cookie);
    const g = stubGoogle(() => undefined);
    const res = await call(`${morgan.cookie}; ${cookie}`, `/api/google/callback?code=c&state=${location.searchParams.get('state')}`);
    expect(res.headers.get('location')).toBe('/settings/sync?google=error');
    expect(g.seen).toHaveLength(0);
    expect(await readAccount(env.CACHE, { member: 'jamie', primary: 'morgan' })).toBeNull();
    expect(await readAccount(env.CACHE, { member: 'morgan', primary: 'morgan' })).toBeNull();
  });

  it('disconnect forgets only the caller\'s connection', async () => {
    await resetGoogle();
    await connectAccount('morgan@example.com', 'rt-morgan', 'morgan');
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    stubGoogle(() => empty(200));
    const jamie = await signedInRequest('jamie');
    expect((await call(jamie.cookie, '/api/google/disconnect', { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await readAccount(env.CACHE, { member: 'jamie', primary: 'morgan' })).toBeNull();
    expect(await readAccount(env.CACHE, { member: 'morgan', primary: 'morgan' })).not.toBeNull();
  });

  it('a frame cannot connect, disconnect, or list calendars', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    expect((await call(frame.cookie, '/api/google/connect')).status).toBe(403);
    expect((await call(frame.cookie, '/api/google/disconnect', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await call(frame.cookie, '/api/google/calendars')).status).toBe(409);
  });
});

describe('calendar picker for another adult (?member=)', () => {
  it('the primary lists an adult\'s calendars with that adult\'s connection, cached for ten minutes', async () => {
    await resetGoogle();
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    const g = stubGoogle(() => json({ items: [{ id: 'jamie-cal', summary: 'Jamie', primary: true }] }), {
      token: (s) => json({ access_token: `at-${new URLSearchParams(s.text).get('refresh_token')}`, expires_in: 3600, token_type: 'Bearer' }),
    });
    const morgan = await signedInRequest('morgan');
    const first = await (await call(morgan.cookie, '/api/google/calendars?member=jamie')).json();
    expect(first).toEqual({ calendars: [{ id: 'jamie-cal', title: 'Jamie', primary: true }] });
    expect(g.api()[0]!.headers.get('authorization')).toBe('Bearer at-rt-jamie');
    expect(await (await call(morgan.cookie, '/api/google/calendars?member=jamie')).json()).toEqual(first);
    expect(g.api()).toHaveLength(1);
  });

  it('an adult may list only their own; a kid, an unknown id or a frame is refused', async () => {
    await resetGoogle();
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    stubGoogle(() => json({ items: [] }));
    const jamie = await signedInRequest('jamie');
    const morgan = await signedInRequest('morgan');
    const frame = await frameSignedIn('Kitchen frame');
    expect((await call(jamie.cookie, '/api/google/calendars?member=morgan')).status).toBe(403);
    expect((await call(jamie.cookie, '/api/google/calendars?member=jamie')).status).toBe(200);
    expect((await call(morgan.cookie, '/api/google/calendars?member=felix')).status).toBe(400);
    expect((await call(morgan.cookie, '/api/google/calendars?member=nobody')).status).toBe(400);
    expect((await call(frame.cookie, '/api/google/calendars?member=jamie')).status).toBe(403);
  });

  it('is 409 when the named adult has no connection', async () => {
    await resetGoogle();
    const morgan = await signedInRequest('morgan');
    expect((await call(morgan.cookie, '/api/google/calendars?member=jamie')).status).toBe(409);
  });
});
