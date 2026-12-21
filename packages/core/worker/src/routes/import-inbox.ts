import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { Hono, type Context } from 'hono';
import type { ImportTokenCreated, ImportTokenStatus } from '@fd/shared';
import { importTokens, members } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { requireAdult } from '../auth/roles.ts';
import { hex, randomToken } from '../lib/crypto.ts';
import { hourlyCap } from '../lib/ratelimit.ts';
import { MAX_FILE_BYTES } from './import.ts';
import { putShare } from '../meals/share.ts';
import { parseCredential, scopedCredential } from '../household/id.ts';

/** Inbox shares an hour per household, as production has it (hourlyCap scales it up in ENV=local). */
export const INBOX_PER_HOUSEHOLD_HOUR = 60;
const HOUR = 3_600_000;

/**
 * Import tokens and the import inbox (for the iOS Shortcut, since iOS has no Web Share Target).
 *  - importTokenRoutes (/api/me/import-token, cookie session as everything in /api): GET status, POST create or regenerate
 *    (the token is in that one response only), DELETE revoke. One token per member; D1 keeps its SHA-256, creation and
 *    last-use time.
 *  - inboxRoutes (POST /api/recipes/import/inbox): `Authorization: Bearer <token>` and nothing else; cookies are ignored.
 *    The path is public to the cookie gate and exempt from the Origin/CSRF rule (index.ts, middleware.ts), which is safe
 *    because the token can't be sent by a cross-site form. JSON {url?, text?} or multipart (file, url, text). It parks the payload
 *    like the share target does (meals/share.ts, ten minutes, tied to the member) and answers { open: <app link> }; the app
 *    opens /recipes/import?inbox=<id>, which imports it behind the full-screen overlay. Nothing is imported here.
 * The token is never logged.
 */
export const IMPORT_TOKEN_PREFIX = 'fdi_';
export const INBOX_PATH = '/api/recipes/import/inbox';

const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

/**
 * The import token's secret from a Bearer value. The value is `<household id>.<tag>.<secret>` like a session cookie
 * (household/id.ts): it must name this household, or be a pre-household token when the legacy household is ours.
 */
async function importSecret(value: string, key: string, householdId: string, legacyId: string | undefined): Promise<string | null> {
  const credential = await parseCredential(value, key);
  if (!credential) return null;
  const owner = credential.kind === 'scoped' ? credential.id : legacyId;
  return owner === householdId && credential.token.startsWith(IMPORT_TOKEN_PREFIX) ? credential.token : null;
}

export const importTokenRoutes = new Hono<AppEnv>();

const memberOf = (c: Context<AppEnv>) => c.var.session?.member_id ?? null;

async function statusOf(c: Context<AppEnv>, member: string): Promise<ImportTokenStatus> {
  const row = await c.var.db.select().from(importTokens).where(eq(importTokens.member_id, member)).get();
  return { exists: !!row, created_at: row?.created_at ?? null, last_used_at: row?.last_used_at ?? null };
}

importTokenRoutes.get('/', async (c) => {
  const member = memberOf(c);
  if (!member) return c.json({ error: 'forbidden' }, 403);
  return c.json(await statusOf(c, member));
});

importTokenRoutes.post('/', requireAdult, async (c) => {
  const member = memberOf(c);
  if (!member) return c.json({ error: 'forbidden' }, 403);
  const now = c.var.providers.clock.now();
  const secret = IMPORT_TOKEN_PREFIX + randomToken(32);
  const hash = await sha256(secret); // only the hash is stored; the token is shown once, in this response
  await c.var.db
    .insert(importTokens)
    .values({ member_id: member, token_hash: hash, created_at: now, last_used_at: null })
    .onConflictDoUpdate({ target: importTokens.member_id, set: { token_hash: hash, created_at: now, last_used_at: null } });
  const token = await scopedCredential(c.var.householdId, secret, c.env.SESSION_KEY);
  const body: ImportTokenCreated = { exists: true, created_at: now, last_used_at: null, token, inbox_url: new URL(INBOX_PATH, c.env.PUBLIC_ORIGIN).toString() };
  return c.json(body, 201);
});

importTokenRoutes.delete('/', async (c) => {
  const member = memberOf(c);
  if (!member) return c.json({ error: 'forbidden' }, 403);
  await c.var.db.delete(importTokens).where(eq(importTokens.member_id, member));
  return c.json({ ok: true });
});

export const inboxRoutes = new Hono<AppEnv>();

const field = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

inboxRoutes.post(
  '/',
  bodyLimit({ maxSize: MAX_FILE_BYTES + 1024 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }),
  async (c) => {
    c.header('cache-control', 'private, no-store');
    const db = c.var.db;
    const now = c.var.providers.clock.now();
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
    if (!(await c.var.lobby.hit(`inbox:ip:${ip}`, 30, 60_000, Date.now()))) return c.json({ error: 'rate_limited' }, 429);

    const auth = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '');
    const unauthorized = () => c.json({ error: 'unauthorized' }, 401);
    if (!auth || auth[1]!.length > 200) return unauthorized();
    const secret = await importSecret(auth[1]!, c.env.SESSION_KEY, c.var.householdId, c.env.LEGACY_HOUSEHOLD_ID);
    if (!secret) return unauthorized();
    const row = await db
      .select({ member_id: importTokens.member_id })
      .from(importTokens)
      .innerJoin(members, eq(members.id, importTokens.member_id))
      .where(
        and(
          eq(importTokens.token_hash, await sha256(secret)),
          isNull(members.archived_at),
          eq(members.kid, false),
          isNotNull(members.email),
        ),
      )
      .get();
    if (!row) return unauthorized();
    if (!(await c.var.lobby.hit(`inbox:member:${row.member_id}`, 20, 60_000, Date.now()))) return c.json({ error: 'rate_limited' }, 429);
    if (!(await c.var.lobby.hit(`inbox:household:${c.var.householdId}`, hourlyCap(c.env, INBOX_PER_HOUSEHOLD_HOUR), HOUR, Date.now()))) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    await db.update(importTokens).set({ last_used_at: now }).where(eq(importTokens.member_id, row.member_id));

    const ct = (c.req.header('content-type') ?? '').toLowerCase();
    let title = '';
    let text = '';
    let url = '';
    let file: { name: string; type: string; bytes: Uint8Array } | null = null;
    if (ct.startsWith('multipart/form-data')) {
      const form = await c.req.formData().catch(() => null);
      if (!form) return c.json({ error: 'bad_request' }, 400);
      title = field(form.get('title'), 500);
      text = field(form.get('text'), 20000);
      url = field(form.get('url'), 2000);
      const f = form.get('file');
      if (f instanceof File && f.size > 0) {
        if (f.size > MAX_FILE_BYTES) return c.json({ error: 'too_large' }, 413);
        file = { name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) };
      }
    } else if (ct.startsWith('application/json')) {
      const j = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!j || typeof j !== 'object') return c.json({ error: 'bad_request' }, 400);
      title = field(j['title'], 500);
      text = field(j['text'], 20000);
      url = field(j['url'], 2000);
    } else return c.json({ error: 'unsupported_media_type' }, 415);
    if (!file && !text.trim() && !url.trim() && !title.trim()) return c.json({ error: 'nothing_to_import' }, 400);

    const id = await putShare(c.env, row.member_id, { title, text, url, file });
    return c.json({ open: new URL(`/recipes/import?inbox=${id}`, c.env.PUBLIC_ORIGIN).toString() }, 201);
  },
);
