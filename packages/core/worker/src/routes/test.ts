import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, HostEnv } from '../env.ts';
import { dayOf } from '../lib/time.ts';
import type { NoticeCategory } from '../push/notice.ts';
import { icsFixture } from '../lib/ics-fixtures.ts';
import { FIXED_NOW, setFixedNowOverride } from '../providers/mock-misc.ts';
import { applyScenario, emptyRemoved, isScenario, restoreRemoved, scenarioInfo, type Removed } from '../providers/mock-scenarios.ts';

/**
 * Test state, ENV=local ONLY (every other env answers 404, as if the route did not exist). Lets tests and visual checks move the
 * fixed clock and apply named data scenarios (providers/mock-scenarios.ts) on any running local server.
 *
 *   GET  /api/test/state   the current state and the scenario names
 *   POST /api/test/state   { clock?: ISO with offset | null, scenario?: name | name[] | null }  replaces the whole state;
 *                          {} resets to the defaults (the seeded clock and data)
 *
 * The state lives in KV (so the dev server's isolates agree) and is loaded on every local request (loadTestState).
 */
export const testRoutes = new Hono<AppEnv>();

const KEY = 'test:state';
interface Stored {
  clock: string | null;
  scenarios: string[];
  removed: Removed;
}
// an older stored state without `cooked` still restores
const withCooked = (r: Removed): Removed => ({ ...r, cooked: r.cooked ?? [] });

async function read(kv: KVNamespace): Promise<Stored | null> {
  return (await kv.get(KEY, 'json')) as Stored | null;
}

/** Called per request in ENV=local with the fixed clock: puts the stored clock override in place. Returns the scenarios. */
export async function loadTestState(kv: KVNamespace): Promise<string[]> {
  const s = await read(kv);
  setFixedNowOverride(s?.clock ? Date.parse(s.clock) : null);
  return s?.scenarios ?? [];
}

/** The stand-in for a host's notice category under the `host-notice` scenario (the self-hosted entry declares none). */
export const TEST_NOTICE: NoticeCategory = { id: 'account', title: 'Account notices', help: 'Messages about your household’s account', audience: 'primary' };

const body = z.object({
  clock: z.string().refine((v) => /(Z|[+-]\d\d:\d\d)$/.test(v) && !Number.isNaN(Date.parse(v)), 'an ISO time with an offset').nullish(),
  scenario: z.union([z.string(), z.array(z.string())]).nullish(),
}).strict();

testRoutes.use('*', async (c, next) => {
  if (c.env.ENV !== 'local') return c.json({ error: 'not_found' }, 404);
  await next();
});

testRoutes.get('/state', async (c) => {
  const s = await read(c.env.CACHE);
  return c.json({ clock: s?.clock ?? null, effective_now: c.var.providers.clock.now(), default_now: FIXED_NOW, scenarios: s?.scenarios ?? [], available: scenarioInfo() });
});

testRoutes.post('/state', async (c) => {
  const parsed = body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'bad_request', message: parsed.error.issues[0]?.message ?? 'bad body' }, 400);
  const scenarios = [parsed.data.scenario ?? []].flat();
  const unknown = scenarios.filter((n) => !isScenario(n));
  if (unknown.length) return c.json({ error: 'unknown_scenario', message: `unknown scenario: ${unknown.join(', ')}`, available: Object.keys(scenarioInfo()) }, 400);

  const db = c.var.db;
  const prev = await read(c.env.CACHE);
  if (prev) await restoreRemoved(db, withCooked(prev.removed));

  const clock = parsed.data.clock ?? null;
  setFixedNowOverride(clock ? Date.parse(clock) : null);
  const removed = emptyRemoved();
  const ctx = { db, calendar: c.var.providers.calendar, today: dayOf(c.var.providers.clock.now(), c.var.providers.clock.timezone) };
  for (const n of scenarios) {
    const r = await applyScenario(n as Parameters<typeof applyScenario>[0], ctx);
    removed.mock_calendar_events.push(...(r.mock_calendar_events ?? []));
    removed.meal_entries.push(...(r.meal_entries ?? []));
    removed.cooked.push(...(r.cooked ?? []));
  }
  if (clock || scenarios.length) await c.env.CACHE.put(KEY, JSON.stringify({ clock, scenarios, removed } satisfies Stored));
  else await c.env.CACHE.delete(KEY);
  return c.json({ ok: true, clock, scenarios });
});

/**
 * The fixture calendars a local subscription points at: GET /api/test/ics/<name>.ics (fixtures/ics/). ENV=local only; every other
 * env answers 404. No session: a feed fetch carries none, so the front mounts this before its household dispatch (front/local.ts).
 * A subscription's own fetch does not come here: lib/safe-fetch.ts reads the same files in process, so any port serves them.
 */
export const icsTestRoutes = new Hono<{ Bindings: HostEnv }>();

icsTestRoutes.get('/api/test/ics/:file', (c) => {
  if (c.env.ENV !== 'local') return c.json({ error: 'not_found' }, 404);
  const text = icsFixture(c.req.param('file'));
  if (text === undefined) return c.json({ error: 'not_found' }, 404);
  return new Response(text, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' } });
});
