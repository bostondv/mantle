// What the household app and the in-process app the assistant tools call (mcp/internal.ts) share, so a route answers both the same.
import type { Context, Hono, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { DEMO_REFUSAL, DemoRefused } from '../demo/refuse.ts';
import { PlanRefused } from '../entitlements/guard.ts';
import type { AppEnv } from '../env.ts';
import { GoogleNotConnected } from '../google/tokens.ts';

/** After a write to the household or its Google connections, the object reschedules its alarms. Mount before the routes. */
export function mountAfterWrites(app: Hono<AppEnv>, afterChange: () => Promise<void>): void {
  const afterWrites = async (c: Context<AppEnv>, next: Next) => {
    await next();
    if (c.req.method !== 'GET' && c.res.ok) await afterChange();
  };
  app.use('/api/household/*', afterWrites);
  app.use('/api/google/*', afterWrites);
  app.use('/api/calendar/subscriptions', afterWrites);
  app.use('/api/calendar/subscriptions/*', afterWrites);
}

export function onRouteError(err: Error, c: Context<AppEnv>): Response {
  if (err instanceof HTTPException) return c.json({ error: err.message || 'error' }, err.status);
  if (err instanceof DemoRefused) return c.json(DEMO_REFUSAL, 403);
  // the plan refuses an add or a use: the caller sees the cap or the feature (entitlements/guard.ts), never a server error
  if (err instanceof PlanRefused) return c.json(err.refusal, 402);
  // a household read or write that needs a Google connection nobody holds (the primary's, or a member calendar's owner's)
  if (err instanceof GoogleNotConnected) return c.json({ error: 'not_connected', message: 'Connect Google first.' }, 409);
  // never log bodies, tokens or codes
  console.error('unhandled', c.req.method, new URL(c.req.url).pathname, err instanceof Error ? err.name : 'unknown');
  return c.json({ error: 'internal_error' }, 500);
}
