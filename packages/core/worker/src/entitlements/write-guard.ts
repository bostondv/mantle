// The write guard for a household on no plan (`none`): a write is refused 402 plan_required before its route runs, so nothing is
// written and the body is not read. Reads are never refused, and the household keeps what it had. Still open: sign-in and
// sign-out (/api/auth; a pairing's frame is still checked against the frames room), the primary's delete of the household, an adult leaving it,
// revoking an assistant's token, and the local test routes. The household app mounts refuseWithoutPlan right after the sign-in gate (household/app.ts), so the
// recipe import inbox and the Web Share Target are covered too.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env.ts';
import { PlanRefused } from './guard.ts';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const OPEN_PATHS = new Set(['/api/household/delete', '/api/household/leave']);
const OPEN_PREFIXES = ['/api/auth/', '/api/test/'];

/** Whether a request may run on a household with no plan: every read, and a write only on one of the open paths. */
export function allowedWithoutPlan(method: string, path: string): boolean {
  if (READS.has(method)) return true;
  if (method === 'DELETE' && path.startsWith('/api/me/mcp-tokens/')) return true;
  return OPEN_PATHS.has(path) || OPEN_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/** Refuses (402 plan_required) a write on a household on no plan. Runs before the route and its body validation. */
export const refuseWithoutPlan: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.plan.plan === 'none' && !allowedWithoutPlan(c.req.method, c.req.path)) {
    throw new PlanRefused({ error: 'plan_required', plan: 'none' });
  }
  await next();
};
