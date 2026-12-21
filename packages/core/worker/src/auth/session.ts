import { eq, lt } from 'drizzle-orm';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { SessionKind } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { AppEnv } from '../env.ts';
import { hmacHex, randomToken } from '../lib/crypto.ts';
import { parseCredential, scopedCredential } from '../household/id.ts';
import { cookieSecure, sessionCookieName } from './cookie.ts';

const DAY = 86_400_000;
export const SESSION_TTL: Record<SessionKind, number> = { phone: 30 * DAY, frame: 365 * DAY };
/** Only write last_seen/expiry when the stored value is older than this (keeps reads cheap). */
const TOUCH_AFTER = 5 * 60_000;

export interface Session {
  id: string;
  kind: SessionKind;
  member_id: string | null;
  device_name: string;
  expires_at: number;
}

type Ctx = Context<AppEnv>;
type CookieCtx = { req: { url: string }; env: { ENV: string } };

/**
 * Cookie name. Production (or any https request): `__Host-session` (Secure, Path=/, no Domain).
 * Local dev over plain http: browsers reject `__Host-` cookies without Secure and Safari rejects
 * Secure cookies on http://localhost, so ENV=local over http uses plain `session`, not Secure.
 */
export function cookieSettings(c: CookieCtx): { name: string; secure: boolean } {
  return { name: sessionCookieName(c.req.url, c.env), secure: cookieSecure(c.req.url, c.env) };
}

export const hashToken = (token: string, key: string) => hmacHex(token, key);

/** The session cookie for a token of one household: `<id>.<tag>.<token>` (household/id.ts). */
export function setSessionCookie<E extends { Bindings: { ENV: string; SESSION_KEY: string } }>(
  c: Context<E, any, any>,
  householdId: string,
  token: string,
  kind: SessionKind,
): Promise<void> {
  return scopedCredential(householdId, token, c.env.SESSION_KEY).then((value) => {
    const { name, secure } = cookieSettings(c);
    setCookie(c, name, value, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: Math.floor(SESSION_TTL[kind] / 1000) });
  });
}

/**
 * Inserts a session row (its token's hash only) and returns the token. The caller sets the cookie: the household object
 * does not know the request, and the front sets the cookie that names the household.
 */
export async function insertSession(
  db: Db,
  key: string,
  opts: { kind: SessionKind; member_id: string | null; device_name: string; user_agent: string | null },
  now = Date.now(),
): Promise<{ token: string; session: Session }> {
  const token = randomToken(32);
  const id = await hashToken(token, key);
  const expires_at = now + SESSION_TTL[opts.kind];
  await db.insert(schema.sessions).values({
    id,
    kind: opts.kind,
    member_id: opts.member_id,
    device_name: opts.device_name,
    user_agent: opts.user_agent?.slice(0, 300) ?? null,
    created_at: now,
    last_seen_at: now,
    expires_at,
  });
  return { token, session: { id, kind: opts.kind, member_id: opts.member_id, device_name: opts.device_name, expires_at } };
}

/** Creates a session row and sets its cookie on this household's request (the in-app path: dev sign-in). */
export async function createSession(c: Ctx, opts: { kind: SessionKind; member_id: string | null; device_name: string }): Promise<Session> {
  const { token, session } = await insertSession(c.var.db, c.env.SESSION_KEY, { ...opts, user_agent: c.req.header('user-agent') ?? null });
  await setSessionCookie(c, c.var.householdId, token, opts.kind);
  return session;
}

/** The session a token is, or null (unknown, or expired). Reads only: the pages use it to tell a signed-in browser. */
export async function sessionOf(db: Db, key: string, token: string, now = Date.now()): Promise<Session | null> {
  if (token.length < 32 || token.length > 128) return null;
  const id = await hashToken(token, key);
  const row = await db.select().from(schema.sessions).where(eq(schema.sessions.id, id)).get();
  if (!row || row.expires_at <= now) return null;
  return { id, kind: row.kind, member_id: row.member_id, device_name: row.device_name, expires_at: row.expires_at };
}

/**
 * The session token in the cookie, or null. The cookie must name this household: its id, or for a pre-household cookie
 * (no dots) the configured legacy household. A wrong tag is no credential at all (household/id.ts).
 */
async function sessionToken(c: Ctx): Promise<string | null> {
  const raw = getCookie(c, cookieSettings(c).name);
  if (!raw) return null;
  const credential = await parseCredential(raw, c.env.SESSION_KEY);
  if (!credential) return null;
  const owner = credential.kind === 'scoped' ? credential.id : c.env.LEGACY_HOUSEHOLD_ID;
  return owner === c.var.householdId ? credential.token : null;
}

/** Looks the cookie up; returns null when missing, unknown, expired or for another household. Slides the expiry. */
export async function loadSession(c: Ctx): Promise<Session | null> {
  const token = await sessionToken(c);
  if (!token || token.length < 32 || token.length > 128) return null;
  const id = await hashToken(token, c.env.SESSION_KEY);
  const row = await c.var.db.select().from(schema.sessions).where(eq(schema.sessions.id, id)).get();
  const now = Date.now();
  if (!row || row.expires_at <= now) return null;
  let expires_at = row.expires_at;
  if (now - row.last_seen_at > TOUCH_AFTER) {
    expires_at = now + SESSION_TTL[row.kind];
    await c.var.db.update(schema.sessions).set({ last_seen_at: now, expires_at }).where(eq(schema.sessions.id, id));
    await setSessionCookie(c, c.var.householdId, token, row.kind);
  }
  return { id, kind: row.kind, member_id: row.member_id, device_name: row.device_name, expires_at };
}

export async function revokeSession(c: Ctx, id: string) {
  await c.var.db.delete(schema.sessions).where(eq(schema.sessions.id, id));
}

export function clearSessionCookie<E extends { Bindings: { ENV: string } }>(c: Context<E, any, any>) {
  const { name, secure } = cookieSettings(c);
  deleteCookie(c, name, { path: '/', secure });
}

export async function purgeExpiredSessions(db: Db, now = Date.now()) {
  await db.delete(schema.sessions).where(lt(schema.sessions.expires_at, now));
}

/** The caller's IP as Cloudflare reports it, for the rate limits. */
export const clientIp = (c: { req: { header(name: string): string | undefined } }) => c.req.header('cf-connecting-ip') ?? 'unknown';
