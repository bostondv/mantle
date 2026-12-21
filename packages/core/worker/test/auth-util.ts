// Shared by the auth tests (not a test file itself). The sign-in state (pairings, links, email codes, invitations, mail and the
// limits' counters) lives in the lobby object, so these helpers reach it through its storage and RPC; sessions stay in the test D1.
import { runInDurableObject } from 'cloudflare:test';
import { env, HOME, workerFetch } from './helpers.ts';
import { linkTokenHash } from '../src/auth/tokens.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';

/** Every table the lobby keeps (lobby/schema.ts). */
const LOBBY_TABLES = ['counters', 'pairings', 'signin_links', 'email_codes', 'invites', 'mail'];

const lobbyObject = () => env.LOBBY.get(env.LOBBY.idFromName('lobby'));

let n = 0;
/** A fresh client IP per call, so the per-IP limits never couple unrelated tests. */
export const freshIp = () => `10.1.${Math.floor(++n / 250)}.${(n % 250) + 1}`;

export const jsonPost = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  workerFetch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': freshIp(), ...headers } });

/** Empties the sessions and the lobby's sign-in state and counters, so each test starts from nothing. */
export async function resetAuthTables() {
  await env.DB.prepare('delete from sessions').run();
  await runInDurableObject(lobbyObject(), (_lobby, state) => {
    for (const t of LOBBY_TABLES) state.storage.sql.exec(`DELETE FROM ${t}`);
  });
}

/** A member sign-in link as the operator route makes it: a random token, only its HMAC stored. Returns the token. */
export async function insertLink(memberId: string, opts: { ttl_ms?: number; used?: boolean } = {}): Promise<string> {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
  const lobby = lobbyOf(env);
  const now = Date.now();
  await lobby.linkCreate({ token_hash: await linkTokenHash(token, env.SESSION_KEY), household_id: HOME, member_id: memberId, now, ttl_ms: opts.ttl_ms ?? 10 * 60_000 });
  if (opts.used) await lobby.linkConsume(await linkTokenHash(token, env.SESSION_KEY), now);
  return token;
}

/** Runs a statement against the lobby's storage (tests only: ageing rows, seeding state the RPC cannot reach). */
export function lobbyExec(sql: string, ...binds: (string | number | null)[]): Promise<void> {
  return runInDurableObject(lobbyObject(), (_lobby, state) => {
    state.storage.sql.exec(sql, ...binds).toArray();
  });
}

/** Rows of a read-only query against the lobby's storage (tests only). */
export function lobbyRows<T extends object>(sql: string, ...binds: (string | number | null)[]): Promise<T[]> {
  return runInDurableObject(lobbyObject(), (_lobby, state) => state.storage.sql.exec(sql, ...binds).toArray() as unknown as T[]);
}

/** Sets a fixed-window counter to `count` for the current window (tests only): the next hit at `key` is over its limit once count reaches it. */
export function fillCounter(key: string, count: number): Promise<void> {
  return runInDurableObject(lobbyObject(), (_lobby, state) => {
    state.storage.sql
      .exec('INSERT INTO counters (key, window_start, count) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = excluded.count', key, Date.now(), count)
      .toArray();
  });
}

/** When a link was used, or null while it is unused (or unknown). */
export async function linkUsedAt(token: string): Promise<number | null> {
  const hash = await linkTokenHash(token, env.SESSION_KEY);
  return runInDurableObject(lobbyObject(), (_lobby, state) => {
    const row = state.storage.sql.exec<{ used_at: number | null }>('SELECT used_at FROM signin_links WHERE token_hash = ?', hash).toArray()[0];
    return row?.used_at ?? null;
  });
}

/** Any request to the Worker, as the helpers send it (path and init). */
export type Send = (path: string, init?: RequestInit) => Promise<Response>;

/** The mails the local mailer kept for an address (newest first; the lobby keeps the last 20). */
export async function mailsTo(address: string): Promise<{ to_address: string; text: string }[]> {
  const { messages } = (await (await workerFetch('/api/test/mail')).json()) as { messages: { to_address: string; text: string }[] };
  return messages.filter((m) => m.to_address === address);
}

/** The six-digit code and the one-tap token in the newest sign-in mail to the address. */
export async function mailFor(address: string): Promise<{ code: string; token: string }> {
  const [mail] = await mailsTo(address);
  const code = /sign-in code is (\d{6})\./.exec(mail?.text ?? '')?.[1];
  const token = /signin\/code\?t=([0-9a-f]{64})/.exec(mail?.text ?? '')?.[1];
  if (!code || !token) throw new Error(`no sign-in mail for ${address}`);
  return { code, token };
}

export const cookieOf = (res: Response, name: string) => {
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  return raw?.split(';')[0];
};
