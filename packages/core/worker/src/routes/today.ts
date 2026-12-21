import { Hono } from 'hono';
import { etag } from 'hono/etag';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';
import { buildToday } from '../today/build.ts';

/**
 * Today read model (plan "Read model for the frame"): everything the Today screen needs in one response.
 *  - GET /api/today  (TodayResponse; etag, so an unchanged poll is a 304)
 */
export const todayRoutes = new Hono<AppEnv>();

todayRoutes.get('/', etag(), async (c) => {
  c.header('cache-control', 'private, no-cache');
  const s = c.var.session;
  // a phone greets its member by name; a frame (shared) greets "everyone"
  const name = s?.kind === 'phone' ? (memberById(c.var.household, s.member_id)?.name ?? null) : null;
  return c.json(await buildToday(c.var.db, c.var.providers, c.var.household, name));
});
