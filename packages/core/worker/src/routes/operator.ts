// The operator routes: the local scripts (scripts/signin-link.ts, scripts/household-import.ts) call these with the operator
// token, a secret in OPERATOR_TOKEN. They sit on the front, before any household is known. With no token set they do not
// exist (404); a wrong token is 401, and the comparison is constant time (both sides hashed first).
import { zValidator } from '@hono/zod-validator';
import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { z } from 'zod';
import { linkTokenHash, newToken } from '../auth/tokens.ts';
import { decodeCursor, legacySourceOf, runMigration, type MigrateOutcome } from '../household/legacy.ts';
import { HOUSEHOLD_ID } from '../household/id.ts';
import { type FrontEnv } from '../front/context.ts';
import { hex, safeEqual } from '../lib/crypto.ts';

/** A sign-in link from the operator works for ten minutes, once (the lobby keeps its hash only). */
export const OPERATOR_LINK_TTL_MS = 10 * 60_000;
const SETUP_LIMIT = 4 * 1024 * 1024;

const migrateBody = z
  .object({
    household_id: z.string().regex(HOUSEHOLD_ID),
    owner_email: z.string().max(254).email(),
    dry_run: z.boolean().default(false),
    replace: z.boolean().default(false),
    /** the time one request may spend before it returns a cursor for the next (a Worker request has a limit on its wall time) */
    budget_ms: z.number().int().min(1_000).max(25_000).default(20_000),
    cursor: z.string().min(1).max(20_000).optional(),
  })
  .strict();

const sha256Hex = async (text: string): Promise<string> => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/** The presented token is the secret. Hashed first, so the comparison is always of equal length. */
async function tokenMatches(given: string, secret: string): Promise<boolean> {
  return safeEqual(await sha256Hex(given), await sha256Hex(secret));
}

const signinLinkBody = z.object({ household_id: z.string().regex(HOUSEHOLD_ID).optional(), member_id: z.string().min(1).max(40) });
const setupBody = z.object({ file: z.unknown(), overwrite: z.boolean().default(false) });

export function operatorRoutes(options: { setup: boolean }): Hono<FrontEnv> {
  const app = new Hono<FrontEnv>();

  app.use('/api/operator/*', async (c, next) => {
    const secret = c.env.OPERATOR_TOKEN;
    if (!secret) return c.json({ error: 'not_found' }, 404);
    const given = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1] ?? '';
    if (!given || !(await tokenMatches(given, secret))) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  /** A ten-minute sign-in link for a member of a household (default: this Worker's fixed household). Returns the URL once. */
  app.post('/api/operator/signin-link', zValidator('json', signinLinkBody), async (c) => {
    const body = c.req.valid('json');
    const f = c.var.front;
    const household = body.household_id ?? f.fixed;
    if (!household) return c.json({ error: 'household_required' }, 400);
    const member = await f.household(household).signInMember(body.member_id);
    if (!member) return c.json({ error: 'unknown_member' }, 404);
    const token = newToken();
    const now = Date.now();
    await f.lobby.linkCreate({
      token_hash: await linkTokenHash(token, c.env.SESSION_KEY),
      household_id: household,
      member_id: member.member_id,
      now,
      ttl_ms: OPERATOR_LINK_TTL_MS,
    });
    return c.json({ url: `${new URL(c.req.url).origin}/signin/link?t=${token}`, expires_at: now + OPERATOR_LINK_TTL_MS }, 201);
  });

  /**
   * The legacy import (household/legacy.ts): copies the single-family deployment into a household. Only a deployment that binds
   * the legacy database and has the hosted import answers; the rest 404. One request does what its budget allows: `done: false`
   * carries the cursor, and the next request resumes from it.
   */
  app.post('/api/operator/migrate', async (c) => {
    const f = c.var.front;
    const legacy = legacySourceOf(c.env);
    const host = f.options.migrate;
    if (!legacy || !host) return c.json({ error: 'not_found' }, 404);
    const parsed = migrateBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'bad_request', message: parsed.error.issues[0]?.message ?? 'bad body' }, 400);
    const body = parsed.data;
    const cursor = body.cursor === undefined ? null : decodeCursor(body.cursor);
    if (body.cursor !== undefined && cursor === null) return c.json({ error: 'bad_cursor' }, 400);

    let outcome: MigrateOutcome;
    try {
      outcome = await runMigration({
        householdId: body.household_id,
        ownerEmail: body.owner_email.trim().toLowerCase(),
        dryRun: body.dry_run,
        replace: body.replace,
        budgetMs: body.budget_ms,
        cursor,
        legacy,
        legacyHouseholdId: c.env.LEGACY_HOUSEHOLD_ID,
        target: f.household(body.household_id),
        photos: c.env.PHOTOS,
        directory: f.directory,
        host,
      });
    } catch (err) {
      console.error('[operator] migrate failed', err instanceof Error ? err.name : 'unknown');
      return c.json({ ok: false, error: 'migrate_failed' }, 500);
    }
    switch (outcome.kind) {
      case 'refused':
        return c.json({ ok: false, error: outcome.error, ...(outcome.problems ? { problems: outcome.problems } : {}) }, outcome.status);
      case 'progress':
        return c.json({ ok: true, done: false, cursor: outcome.cursor, report: outcome.report });
      case 'done':
        return c.json({ ok: true, done: true, report: outcome.report });
      case 'failed':
        return c.json({ ok: false, error: outcome.error, detail: outcome.detail, cursor: outcome.cursor, report: outcome.report }, 500);
    }
  });

  if (options.setup) {
    /** Loads a household file into the fixed household (self-hosted). Refused when it is already set up, unless overwrite. */
    app.post(
      '/api/operator/setup',
      bodyLimit({ maxSize: SETUP_LIMIT, onError: (c) => c.json({ error: 'too_large' }, 413) }),
      zValidator('json', setupBody),
      async (c) => {
        const f = c.var.front;
        if (f.fixed === null) return c.json({ error: 'not_found' }, 404);
        const body = c.req.valid('json');
        const result = await f.household(f.fixed).importFile({ file: body.file, overwrite: body.overwrite, by: 'operator' });
        if (result.ok) return c.json({ ok: true, members: result.members });
        if (result.error === 'already_set_up') return c.json({ error: 'already_set_up' }, 409);
        return c.json({ error: 'invalid', message: result.message ?? 'invalid' }, 400);
      },
    );
  }
  return app;
}
