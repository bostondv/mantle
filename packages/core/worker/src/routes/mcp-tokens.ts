import { zValidator } from '@hono/zod-validator';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { McpToken, McpTokenCreated, McpTokensResponse } from '@fd/shared';
import { requireAdult } from '../auth/roles.ts';
import { mcpTokens } from '../db/schema.ts';
import { connectedApps, revokeGrant } from '../oauth/grants.ts';
import type { AppEnv } from '../env.ts';
import { scopedCredential } from '../household/id.ts';
import { randomToken } from '../lib/crypto.ts';
import { hashMcpSecret, MCP_PATH, MCP_TOKEN_PREFIX } from '../mcp/token.ts';

/**
 * An adult's own assistant tokens (Settings > Connected apps), cookie session as everything in /api:
 *  - GET    /api/me/mcp-tokens      (McpTokensResponse: the tokens, and the apps connected with OAuth)
 *  - DELETE /api/me/mcp-tokens/apps/:id  disconnect an app
 *  - POST   /api/me/mcp-tokens      (CreateMcpTokenRequest; the token is in that one response only)
 *  - DELETE /api/me/mcp-tokens/:id  revoke (open on a household with no plan too: entitlements/write-guard.ts)
 */
export const mcpTokenRoutes = new Hono<AppEnv>();

export const MAX_TOKENS_PER_MEMBER = 20;

mcpTokenRoutes.use('*', requireAdult);

const columns = { id: mcpTokens.id, name: mcpTokens.name, scope: mcpTokens.scope, created_at: mcpTokens.created_at, last_used_at: mcpTokens.last_used_at };
const serverUrl = (origin: string) => new URL(MCP_PATH, origin).toString();

mcpTokenRoutes.get('/', async (c) => {
  const tokens: McpToken[] = await c.var.db
    .select(columns)
    .from(mcpTokens)
    .where(eq(mcpTokens.member_id, c.var.session!.member_id!))
    .orderBy(desc(mcpTokens.created_at))
    .all();
  const apps = await connectedApps(c.var.db, c.var.session!.member_id!);
  return c.json({ tokens, apps, url: serverUrl(c.env.PUBLIC_ORIGIN) } satisfies McpTokensResponse);
});

mcpTokenRoutes.post(
  '/',
  zValidator('json', z.object({ name: z.string().trim().min(1).max(60), scope: z.enum(['read', 'read_write']) })),
  async (c) => {
    const member = c.var.session!.member_id!;
    const { name, scope } = c.req.valid('json');
    const mine = await c.var.db.select({ id: mcpTokens.id }).from(mcpTokens).where(eq(mcpTokens.member_id, member)).all();
    if (mine.length >= MAX_TOKENS_PER_MEMBER) {
      return c.json({ error: 'too_many_tokens', message: `Revoke a token first (at most ${MAX_TOKENS_PER_MEMBER}).` }, 409);
    }
    const secret = MCP_TOKEN_PREFIX + randomToken(32);
    const row = { id: `mt_${randomToken(12)}`, name, scope, created_at: c.var.providers.clock.now(), last_used_at: null };
    await c.var.db.insert(mcpTokens).values({ ...row, member_id: member, token_hash: await hashMcpSecret(secret) });
    const token = await scopedCredential(c.var.householdId, secret, c.env.SESSION_KEY);
    return c.json({ ...row, token, url: serverUrl(c.env.PUBLIC_ORIGIN) } satisfies McpTokenCreated, 201);
  },
);

mcpTokenRoutes.delete('/apps/:id', zValidator('param', z.object({ id: z.string().min(1).max(60) })), async (c) => {
  const gone = await revokeGrant(c.var.db, c.req.valid('param').id, c.var.session!.member_id!);
  return gone ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
});

mcpTokenRoutes.delete('/:id', zValidator('param', z.object({ id: z.string().min(1).max(60) })), async (c) => {
  const gone = await c.var.db
    .delete(mcpTokens)
    .where(and(eq(mcpTokens.id, c.req.valid('param').id), eq(mcpTokens.member_id, c.var.session!.member_id!)))
    .returning({ id: mcpTokens.id });
  return gone.length ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
});
