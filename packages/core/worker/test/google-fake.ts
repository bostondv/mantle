/**
 * Test helpers for the Google code: a stubbed global fetch that records every request. The token endpoint is
 * answered here (each refresh returns a new `at<N>` token); every other URL goes to the test's route function.
 */
import { env } from './helpers.ts';
import { vi } from 'vitest';
import { encryptToken } from '../src/google/crypto.ts';
import { clearAccount, type Connection, KEYS, LEGACY_ACCOUNT_KEY, saveAccount } from '../src/google/store.ts';

export interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  bytes: Uint8Array;
  text: string;
}

export type Route = (seen: Seen) => Response | undefined | Promise<Response | undefined>;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const empty = (status = 204) => new Response(null, { status });

let tokenSeq = 0;

export function stubGoogle(route: Route, opts: { expiresIn?: number; token?: (seen: Seen) => Response } = {}) {
  const seen: Seen[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as string, init);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const s: Seen = { method: req.method, url: new URL(req.url), headers: req.headers, bytes, text: new TextDecoder().decode(bytes) };
    seen.push(s);
    if (s.url.origin === 'https://oauth2.googleapis.com' && s.url.pathname === '/token') {
      return opts.token ? opts.token(s) : json({ access_token: `at${++tokenSeq}`, expires_in: opts.expiresIn ?? 3600, token_type: 'Bearer' });
    }
    const res = await route(s);
    if (!res) throw new Error(`unexpected fetch ${s.method} ${s.url.href}`);
    return res;
  });
  /** Requests to the Google APIs (token calls excluded), in order. */
  const api = () => seen.filter((s) => !(s.url.origin === 'https://oauth2.googleapis.com'));
  return { seen, spy, api };
}

/** The connection of the example primary (morgan), for providers built on the household's Google duties. */
export const PRIMARY: Connection = { member: 'morgan', primary: 'morgan' };

/** The example household's members (household.example.json): every one may hold a connection. */
export const CONNECTABLE = ['morgan', 'jamie', 'nora', 'felix'];

/**
 * Stores a connected account for `member` (default morgan, the example primary) whose refresh token is `refresh-1`,
 * sealed with the test SESSION_KEY.
 */
export async function connectAccount(email = 'family@example.com', refresh = 'refresh-1', member = 'morgan') {
  await saveAccount(env.CACHE, member, {
    email,
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/tasks'],
    refresh: await encryptToken(refresh, env.SESSION_KEY),
    connected_at: 1,
  });
}

/** Clears every Google key in KV (every connection, the legacy one, the backup record) so each test starts disconnected. */
export async function resetGoogle() {
  for (const m of CONNECTABLE) await clearAccount(env.CACHE, m);
  await env.CACHE.delete(LEGACY_ACCOUNT_KEY);
  await env.CACHE.delete(KEYS.backup);
}

export { env };
