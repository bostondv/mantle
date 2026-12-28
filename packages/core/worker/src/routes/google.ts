import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type {
  BackupNowResponse, BackupRecord, GoogleCalendarsResponse, GoogleConnection, GoogleStatus, GoogleTaskListsResponse,
} from '@fd/shared';
import { adultOf, requirePrimary, roleOf } from '../auth/roles.ts';
import { requireFeature } from '../entitlements/guard.ts';
import { runBackup } from '../backup/drive.ts';
import { cookieSettings } from '../auth/session.ts';
import { choresSyncStatus } from '../chores/sync.ts';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';
import { GoogleApiError, gpaginate } from '../google/api.ts';
import { decryptToken, encryptToken } from '../google/crypto.ts';
import { authorizeUrl, emailFromIdToken, exchangeCode, oauthConfigured, redirectUriFor, revokeToken, SCOPES } from '../google/oauth.ts';
import {
  clearAccount, connectionOf, connectionStatus, type Connection, householdConnection, KEYS, LISTING_TTL_S, readAccount, saveAccount,
} from '../google/store.ts';
import { cacheAccessToken, GoogleNotConnected } from '../google/tokens.ts';
import { pkceChallenge, randomToken, safeEqual, signValue, verifySigned } from '../lib/crypto.ts';

/**
 * Google connections (plan section 0c and the Settings card). One connection per adult (google/store.ts); only the Worker
 * talks to Google, the browser sees status and the two redirects.
 *  - GET  /api/google/connect       start the consent screen for the signed-in adult (frames and kids: 403)
 *  - GET  /api/google/callback      Google returns here; stores the sealed refresh token under the adult named in the
 *                                   signed state cookie, then redirects to /settings/sync?google=connected|denied|error
 *  - GET  /api/google/status        { me, household }: the caller's connection, and the primary's with the backup record
 *                                   and the chores sync
 *  - POST /api/google/disconnect    the caller's connection: revoke (best effort) and forget it
 *  - GET  /api/google/calendars     the caller's writable calendars; ?member=<adult> lists another adult's (the primary,
 *                                   or that adult). Cached per connection for 10 minutes.
 *  - GET  /api/google/tasklists     the caller's Tasks lists (cached like the calendars)
 *  - POST /api/google/backup        back up now: primary only, once per 10 minutes
 */
export const googleRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

const OAUTH_COOKIE = 'fd_google_oauth';
/** The cookie is only sent to the callback, so it cannot leak to other paths. */
const OAUTH_PATH = '/api/google/callback';
const OAUTH_TTL_S = 600;
/** Manual backups: one per this many seconds, across the household (a KV key, so it is best effort under races). */
const BACKUP_COOLDOWN = 'google:backup-cooldown';
const BACKUP_COOLDOWN_S = 600;

const NO_CONNECTION: GoogleConnection = { connected: false, email: null, scopes: [], connected_at: null, needs_reconnect: false };

const forbidden = (c: Ctx) => c.json({ error: 'forbidden', message: 'Only a signed-in adult can manage a Google connection.' }, 403);
const notConfigured = (c: Ctx) => c.json({ error: 'not_configured', message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set.' }, 501);
const notConnected = (c: Ctx) => c.json({ error: 'not_connected', message: 'Connect Google first.' }, 409);

/** The caller's own connection, or null for a frame (and anyone who is not an adult). */
function callerConnection(c: Ctx): Connection | null {
  const me = adultOf(c);
  return me ? connectionOf(c.var.household, me.id) : null;
}

/** GoogleStatus: the caller's connection, and the household's (the primary's) with the backup and the chores sync. */
async function statusBody(c: Ctx): Promise<GoogleStatus> {
  const h = c.var.household;
  const me = callerConnection(c);
  return {
    // a demo household cannot connect Google (demo/refuse.ts), so the screens offer none of it
    available: oauthConfigured(c.env) && !c.var.demo,
    me: me ? await connectionStatus(c.env, me) : NO_CONNECTION,
    household: {
      ...(await connectionStatus(c.env, householdConnection(h))),
      primary: h.primaryMember,
      last_backup: await c.env.CACHE.get<BackupRecord>(KEYS.backup, 'json'),
      chores_sync: await choresSyncStatus(c.env.CACHE, h.choresList ?? null),
    },
  };
}

/** Maps the errors a Google call can raise to answers the Settings card can show. Anything else is a 500. */
function googleFailure(c: Ctx, err: unknown) {
  if (err instanceof GoogleNotConnected) return notConnected(c);
  if (err instanceof GoogleApiError) return c.json({ error: 'google_unavailable', message: 'Google did not answer. Try again.' }, 502);
  throw err;
}

/** Clears the state cookie and returns to Settings with a result code. */
function back(c: Ctx, result: 'connected' | 'denied' | 'error') {
  deleteCookie(c, OAUTH_COOKIE, { path: OAUTH_PATH, secure: cookieSettings(c).secure });
  return c.redirect(`/settings/sync?google=${result}`, 302);
}

/** A picker's list for one connection, cached in KV for ten minutes. A failed load is not cached. */
async function cachedListing<T>(kv: KVNamespace, key: string, load: () => Promise<T>): Promise<T> {
  const hit = await kv.get<T>(key, 'json');
  if (hit) return hit;
  const value = await load();
  await kv.put(key, JSON.stringify(value), { expirationTtl: LISTING_TTL_S });
  return value;
}

/**
 * The connection a calendar picker lists. Without ?member it is the caller's. With ?member=<adult> it is that adult's:
 * the primary may name any adult, and an adult may name only themselves. A frame may name nobody.
 */
function pickerConnection(c: Ctx, member: string | undefined): { conn: Connection } | { res: Response } | null {
  if (member === undefined) {
    const conn = callerConnection(c);
    return conn ? { conn } : null;
  }
  const role = roleOf(c);
  if (role === 'frame') return { res: forbidden(c) };
  const target = memberById(c.var.household, member);
  if (!target || target.kid || !target.email) {
    return { res: c.json({ error: 'invalid_request', message: 'member must be an adult in the household' }, 400) };
  }
  if (role !== 'primary' && target.id !== adultOf(c)!.id) {
    return { res: c.json({ error: 'forbidden', message: 'Only the primary member can list another adult\'s calendars.' }, 403) };
  }
  return { conn: connectionOf(c.var.household, target.id) };
}

googleRoutes.get('/connect', async (c) => {
  const me = adultOf(c);
  if (!me) return forbidden(c);
  if (!oauthConfigured(c.env)) return notConfigured(c);
  const state = randomToken(16);
  const verifier = randomToken(32);
  // the member who started the connection travels in the signed cookie: the callback stores the token under them
  setCookie(c, OAUTH_COOKIE, await signValue(`${state}.${verifier}.${me.id}`, c.env.SESSION_KEY), {
    httpOnly: true,
    secure: cookieSettings(c).secure,
    sameSite: 'Lax',
    path: OAUTH_PATH,
    maxAge: OAUTH_TTL_S,
  });
  const url = authorizeUrl({
    clientId: c.env.GOOGLE_CLIENT_ID ?? '',
    redirectUri: redirectUriFor(c.env.PUBLIC_ORIGIN),
    state,
    codeChallenge: await pkceChallenge(verifier),
  });
  return c.redirect(url, 302);
});

googleRoutes.get('/callback', async (c) => {
  const q = c.req.query();
  if (q.error) return back(c, 'denied');
  const me = adultOf(c);
  if (!me || !oauthConfigured(c.env) || !q.code || !q.state) return back(c, 'error');

  const signed = getCookie(c, OAUTH_COOKIE);
  const value = signed ? await verifySigned(signed, c.env.SESSION_KEY) : null;
  const [state, verifier, member] = value?.split('.') ?? [];
  // only the adult who started the connection can finish it (member ids never hold a '.')
  if (!state || !verifier || member !== me.id || !safeEqual(state, q.state)) return back(c, 'error');

  try {
    const tokens = await exchangeCode(c.env, { code: q.code, verifier, redirectUri: redirectUriFor(c.env.PUBLIC_ORIGIN) });
    const email = tokens.id_token ? emailFromIdToken(tokens.id_token) : null;
    // access_type=offline + prompt=consent should always return a refresh token; without one nothing can refresh
    if (!tokens.refresh_token || !email) return back(c, 'error');
    await saveAccount(c.env.CACHE, me.id, {
      email,
      scopes: (tokens.scope ?? SCOPES).split(' '),
      refresh: await encryptToken(tokens.refresh_token, c.env.SESSION_KEY),
      connected_at: Date.now(),
    });
    await cacheAccessToken(c.env.CACHE, me.id, tokens.access_token, tokens.expires_in ?? 3600);
    return back(c, 'connected');
  } catch (err) {
    console.error('[google] connect failed:', err instanceof Error ? err.name : 'unknown');
    return back(c, 'error');
  }
});

googleRoutes.get('/status', async (c) => c.json(await statusBody(c)));

googleRoutes.post('/disconnect', async (c) => {
  const conn = callerConnection(c);
  if (!conn) return forbidden(c);
  const account = await readAccount(c.env.CACHE, conn);
  if (account) {
    // best effort: if the sealed token can't be opened there is nothing to revoke, and the local copy goes either way
    try {
      await revokeToken(await decryptToken(account.refresh, c.env.SESSION_KEY));
    } catch {
      /* unreadable token */
    }
  }
  await clearAccount(c.env.CACHE, conn.member);
  return c.json(await statusBody(c));
});

googleRoutes.get('/calendars', async (c) => {
  const picked = pickerConnection(c, c.req.query('member'));
  if (!picked) return notConnected(c);
  if ('res' in picked) return picked.res;
  const conn = picked.conn;
  try {
    const body = await cachedListing<GoogleCalendarsResponse>(c.env.CACHE, KEYS.calendars(conn.member), async () => {
      const rows = await gpaginate<{ id: string; summary?: string; primary?: boolean }>(
        c.env,
        conn,
        'calendar',
        'https://www.googleapis.com/calendar/v3/users/me/calendarList',
        { minAccessRole: 'writer', maxResults: '250' },
      );
      return { calendars: rows.map((r) => ({ id: r.id, title: r.summary ?? r.id, primary: r.primary === true })) };
    });
    return c.json(body);
  } catch (err) {
    return googleFailure(c, err);
  }
});

/** Back up now: the same backup as the nightly one, for the primary on a phone, at most once per 10 minutes. */
googleRoutes.post('/backup', requirePrimary, requireFeature('google_backup'), async (c) => {
  if (!(await readAccount(c.env.CACHE, householdConnection(c.var.household)))) return notConnected(c);
  if (await c.env.CACHE.get(BACKUP_COOLDOWN)) {
    return c.json({ error: 'rate_limited', message: 'A backup ran in the last 10 minutes. Try again shortly.' }, 429);
  }
  await c.env.CACHE.put(BACKUP_COOLDOWN, '1', { expirationTtl: BACKUP_COOLDOWN_S });
  const result = await runBackup(c.env, c.var.db);
  if (result.status === 'ok') {
    const body: BackupNowResponse = { ok: true, file: result.file, bytes: result.bytes, files: result.files, removed: result.removed };
    return c.json(body);
  }
  if (result.status === 'skipped') return notConnected(c);
  return c.json({ error: 'backup_failed', message: 'The backup did not finish. It is recorded in Settings.' }, 502);
});

googleRoutes.get('/tasklists', async (c) => {
  const conn = callerConnection(c);
  if (!conn) return notConnected(c);
  try {
    const body = await cachedListing<GoogleTaskListsResponse>(c.env.CACHE, KEYS.tasklists(conn.member), async () => {
      const rows = await gpaginate<{ id: string; title: string }>(c.env, conn, 'tasks', 'https://www.googleapis.com/tasks/v1/users/@me/lists', {
        maxResults: '100',
      });
      return { tasklists: rows.map((r) => ({ id: r.id, title: r.title })) };
    });
    return c.json(body);
  } catch (err) {
    return googleFailure(c, err);
  }
});
