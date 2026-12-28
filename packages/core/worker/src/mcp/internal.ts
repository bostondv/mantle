// The app the tools call: the same route modules as the web app's /api, with the token's member as the session. It is built
// per request and only ever called in process (nothing routes a network request to it), and no header sets who is asking.
import { Hono, type Context } from 'hono';
import { refuseWithoutPlan } from '../entitlements/write-guard.ts';
import type { AppEnv } from '../env.ts';
import { mountAfterWrites, onRouteError } from '../household/http.ts';
import { calendarRoutes } from '../routes/calendar.ts';
import { choresRoutes } from '../routes/chores.ts';
import { draftsRoutes } from '../routes/drafts.ts';
import { groceriesRoutes } from '../routes/groceries.ts';
import { importRoutes } from '../routes/import.ts';
import { listsRoutes } from '../routes/lists.ts';
import { mealsRoutes } from '../routes/meals.ts';
import { notesRoutes } from '../routes/notes.ts';
import { recipesRoutes } from '../routes/recipes.ts';
import { todayRoutes } from '../routes/today.ts';
import type { McpCaller } from './token.ts';

/** A route's refusal, passed to the assistant as it is. */
export class RouteRefused extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super('route_refused');
  }
}

export type Api = <T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<T>;

export function internalApi(outer: Context<AppEnv>, caller: McpCaller, afterChange: () => Promise<void>): Api {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    const v = outer.var;
    c.set('db', v.db);
    c.set('householdId', v.householdId);
    c.set('household', v.household);
    c.set('providers', v.providers);
    c.set('plan', v.plan);
    c.set('directory', v.directory);
    c.set('lobby', v.lobby);
    c.set('session', { id: `mcp:${caller.id}`, kind: 'phone', member_id: caller.member_id, device_name: caller.name, expires_at: Number.MAX_SAFE_INTEGER });
    await next();
  });
  app.use('*', refuseWithoutPlan);
  mountAfterWrites(app, afterChange);
  app.route('/api/today', todayRoutes);
  app.route('/api/calendar', calendarRoutes);
  app.route('/api/chores', choresRoutes);
  app.route('/api/lists', listsRoutes);
  app.route('/api/meals', mealsRoutes);
  app.route('/api/recipes', recipesRoutes);
  app.route('/api/groceries', groceriesRoutes);
  app.route('/api/notes', notesRoutes);
  app.route('/api/import', importRoutes);
  app.route('/api/drafts', draftsRoutes);
  app.onError(onRouteError);

  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await app.request(
      new URL(path, outer.req.url).toString(),
      { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) },
      outer.env,
    );
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new RouteRefused(res.status, data);
    return data as T;
  };
}
