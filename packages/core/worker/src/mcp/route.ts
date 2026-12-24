// POST /mcp (Streamable HTTP, stateless: no sessions, no event stream). The household is already picked (front/app.ts);
// here the token is checked, the limits counted, and the request handed to the MCP server built for that caller.
import { createMcpHandler, isLegacyRequest, WebStandardStreamableHTTPServerTransport, type McpServer } from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { mcpTokens, oauthGrants } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { hourlyCap } from '../lib/ratelimit.ts';
import { bearerChallenge } from '../oauth/metadata.ts';
import { internalApi } from './internal.ts';
import { buildServer } from './server.ts';
import { findMcpCaller } from './token.ts';

export const MCP_PER_TOKEN_MINUTE = 120;
/** Requests an hour per household, as production has it (hourlyCap scales it up in ENV=local). */
export const MCP_PER_HOUSEHOLD_HOUR = 1200;
const MAX_BODY_BYTES = 256 * 1024;

/**
 * One request, one server, a plain JSON answer. The 2026-07-28 handler answers in JSON while a tool sends no
 * notifications (none does); its own 2025 fallback always streams, so those clients get a transport set to JSON.
 */
async function serve(request: Request, server: () => McpServer): Promise<Response> {
  if (!(await isLegacyRequest(request))) return createMcpHandler(server, { legacy: 'reject', maxSubscriptions: 0 }).fetch(request);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server().connect(transport);
  return transport.handleRequest(request);
}

export function mcpRoutes(afterChange: () => Promise<void>): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  routes.use('*', async (c, next) => {
    await next();
    c.res.headers.set('cache-control', 'private, no-store');
  });

  routes.post('/', bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) }), async (c) => {
    // a browser page on another site must not reach the server; assistants send no Origin
    const origin = c.req.header('origin');
    if (origin !== undefined && origin !== new URL(c.req.url).origin) return c.json({ error: 'bad_origin' }, 403);

    const bearer = /^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1];
    const caller = bearer ? await findMcpCaller(c.var.db, bearer, c.env.SESSION_KEY, c.var.householdId) : null;
    if (!caller) {
      c.header('www-authenticate', bearerChallenge(c.req.url, bearer !== undefined));
      return c.json({ error: 'unauthorized' }, 401);
    }
    const { lobby, householdId } = c.var;
    if (
      !(await lobby.hit(`mcp:token:${caller.id}`, MCP_PER_TOKEN_MINUTE, 60_000, Date.now())) ||
      !(await lobby.hit(`mcp:household:${householdId}`, hourlyCap(c.env, MCP_PER_HOUSEHOLD_HOUR), 3_600_000, Date.now()))
    ) {
      return c.json({ error: 'rate_limited' }, 429);
    }
    const used = caller.kind === 'oauth' ? oauthGrants : mcpTokens;
    await c.var.db.update(used).set({ last_used_at: c.var.providers.clock.now() }).where(eq(used.id, caller.id));

    const res = await serve(c.req.raw, () => buildServer(c.var, caller.scope, internalApi(c, caller, afterChange)));
    return new Response(res.body, res);
  });

  routes.all('/', (c) => c.json({ error: 'method_not_allowed' }, 405, { allow: 'POST' }));

  return routes;
}
