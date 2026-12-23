// The operator routes: the local scripts (scripts/signin-link.ts, scripts/household-import.ts) call these with the operator
// token, a secret in OPERATOR_TOKEN. They sit on the front, before any household is known. With no token set they do not
// exist (404); a wrong token is 401, and the comparison is constant time (both sides hashed first).
import { zValidator } from '@hono/zod-validator';
import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { z } from 'zod';
import { linkTokenHash, newToken } from '../auth/tokens.ts';
import { HOUSEHOLD_ID } from '../household/id.ts';
import { type FrontEnv } from '../front/context.ts';
import { hex, safeEqual } from '../lib/crypto.ts';

/** A sign-in link from the operator works for ten minutes, once (the lobby keeps its hash only). */
export const OPERATOR_LINK_TTL_MS = 10 * 60_000;
const SETUP_LIMIT = 4 * 1024 * 1024;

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
