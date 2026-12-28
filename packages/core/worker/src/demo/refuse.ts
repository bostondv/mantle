// What a demo household refuses (demo/content.ts makes one; household/do.ts createDemo marks it). A demo is a stranger's to
// play in: nothing may reach another service or person, leave a way back in, or take an upload, and nothing at all answers
// after it expires. Every refusal is one code, `demo_unavailable`. Refusals that depend on a request's body (a member's email,
// the weather location) are in their routes (routes/household.ts).
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env.ts';
import { MCP_PATH } from '../mcp/token.ts';
import { INBOX_PATH } from '../routes/import-inbox.ts';

export const DEMO_REFUSAL = { error: 'demo_unavailable', message: "This isn't available in the demo." } as const;

export class DemoRefused extends Error {
  constructor() {
    super(DEMO_REFUSAL.error);
    this.name = 'DemoRefused';
  }
}

/** Refused whole, reads too. */
const CLOSED = [MCP_PATH, INBOX_PATH, '/recipes/share-target', '/api/import', '/api/geocode', '/api/household/export', '/api/auth/pair', '/api/google'];
/** Readable (the screens list what is there: nothing), not writable. */
const READ_ONLY = [
  '/api/calendar/subscriptions',
  '/api/household/invites',
  '/api/push',
  '/api/me/import-token',
  '/api/me/mcp-tokens',
  '/api/me/chore-mirror',
  '/api/drawings',
  '/api/recipes/photo',
];
const READ_ONLY_PATTERN = /^\/api\/(lists\/[^/]+\/syncs|photos\/albums\/[^/]+\/upload)(\/|$)/;

const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

export function refusedInDemo(method: string, path: string): boolean {
  // the one Google read: "not connected", which the settings screens ask for
  if (path === '/api/google/status' && method === 'GET') return false;
  if (CLOSED.some((p) => under(path, p))) return true;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return READ_ONLY.some((p) => under(path, p)) || READ_ONLY_PATTERN.test(path);
}

/** Mounted first in the household app (household/app.ts), before the assistants' route and the gate. */
export const refuseInDemo: MiddlewareHandler<AppEnv> = async (c, next) => {
  const demo = c.var.demo;
  if (demo && (Date.now() >= demo.expires_at || refusedInDemo(c.req.method, c.req.path))) throw new DemoRefused();
  await next();
};
