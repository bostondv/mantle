import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TodayResponse } from '@fd/shared';
import calendarFixture from '../../../../fixtures/calendar.json';
import { exports } from 'cloudflare:workers';

const app = exports.default;
import { testRoutes } from '../src/routes/test.ts';
import { getDb } from '../src/db/index.ts';
import type { Env } from '../src/env.ts';
import { mockCalendarEvents } from '../src/db/schema.ts';
import { FIXED_NOW } from '../src/providers/mock-misc.ts';
import { anonRequest, env, householdFetch, PRODUCTION, signedInRequest } from './helpers.ts';
import { seedMeals } from './meals-seed.ts';

// POST /api/test/state: the local-only clock override and data scenarios (routes/test.ts, providers/mock-scenarios.ts).
beforeAll(async () => {
  const db = getDb(env.DB);
  for (const e of calendarFixture.events) await db.insert(mockCalendarEvents).values({ ...e, updated_at: 0 });
  await seedMeals();
});

afterEach(async () => {
  const as = await signedInRequest();
  await as.post('/api/test/state', {});
});

const today = async () => {
  const as = await signedInRequest();
  return as.json<TodayResponse>(await as.get('/api/today'));
};

describe('/api/test/state', () => {
  it('needs a session', async () => {
    expect((await anonRequest('/api/test/state')).status).toBe(401);
  });

  it('moves the clock and resets it with {}', async () => {
    const as = await signedInRequest();
    expect((await as.post('/api/test/state', { clock: '2026-10-12T17:55:00-04:00' })).status).toBe(200);
    const clock = await as.json<{ now: number }>(await as.get('/api/clock'));
    expect(clock.now).toBe(Date.parse('2026-10-12T17:55:00-04:00'));
    expect((await as.post('/api/test/state', {})).status).toBe(200);
    expect((await as.json<{ now: number }>(await as.get('/api/clock'))).now).toBe(FIXED_NOW);
  });

  it('no-dinner removes tonight, and a reset puts it back', async () => {
    const as = await signedInRequest();
    expect((await today()).tonight.entry).toMatchObject({ meal: 'dinner', date: '2026-10-12' });
    expect((await as.post('/api/test/state', { scenario: 'no-dinner' })).status).toBe(200);
    expect((await today()).tonight.entry).toBeNull();
    await as.post('/api/test/state', {});
    expect((await today()).tonight.entry).toMatchObject({ meal: 'dinner', date: '2026-10-12' });
  });

  it('empty-day clears today, including series, and a reset restores it', async () => {
    const as = await signedInRequest();
    const before = await today();
    expect(before.events.length).toBeGreaterThan(3);
    await as.post('/api/test/state', { scenario: ['empty-day'] });
    expect((await today()).events).toEqual([]);
    await as.post('/api/test/state', {});
    expect((await today()).events.length).toBe(before.events.length);
  });

  it('replaces the whole state each time (the clock goes back when only a scenario is sent)', async () => {
    const as = await signedInRequest();
    await as.post('/api/test/state', { clock: '2026-10-12T21:15:00-04:00', scenario: 'no-dinner' });
    await as.post('/api/test/state', { scenario: 'no-dinner' });
    expect((await as.json<{ now: number }>(await as.get('/api/clock'))).now).toBe(FIXED_NOW);
    const st = await as.json<{ scenarios: string[]; clock: string | null }>(await as.get('/api/test/state'));
    expect(st).toMatchObject({ clock: null, scenarios: ['no-dinner'] });
  });

  it('rejects an unknown scenario and a clock without an offset', async () => {
    const as = await signedInRequest();
    expect((await as.post('/api/test/state', { scenario: 'nope' })).status).toBe(400);
    expect((await as.post('/api/test/state', { clock: '2026-10-12T17:55:00' })).status).toBe(400);
    expect((await as.post('/api/test/state', { other: 1 })).status).toBe(400);
  });
});

describe('/api/test/state outside ENV=local', () => {
  it('answers 404 (the route does not exist) in production', async () => {
    const as = await signedInRequest();
    const production = householdFetch(PRODUCTION);
    for (const method of ['GET', 'POST']) {
      const res = await production(
        new Request('https://family.example.com/api/test/state', {
          method,
          headers: { cookie: as.cookie, origin: 'https://family.example.com', 'content-type': 'application/json' },
          body: method === 'POST' ? JSON.stringify({ clock: '2026-10-12T17:55:00-04:00' }) : undefined,
        }),
      );
      expect(res.status, method).not.toBe(200);
      expect([401, 404]).toContain(res.status);
    }
  });

  it('the route itself answers 404 for every method outside local, whatever the session', async () => {
    const production = { ...env, ENV: 'production' } as Env;
    for (const [method, body] of [['GET', undefined], ['POST', JSON.stringify({ clock: '2026-10-12T17:55:00-04:00' })]] as const) {
      const res = await testRoutes.request('/state', { method, body, headers: { 'content-type': 'application/json' } }, production);
      expect(res.status, method).toBe(404);
    }
    // and the clock was not touched
    const as = await signedInRequest();
    expect((await as.json<{ now: number }>(await as.get('/api/clock'))).now).toBe(FIXED_NOW);
  });
});

describe('uncooked scenario', () => {
  it('clears cooked_at on tonight and a reset restores it', async () => {
    const { mealEntries } = await import('../src/db/schema.ts');
    const { and, eq } = await import('drizzle-orm');
    const db = getDb(env.DB);
    const dinner = and(eq(mealEntries.date, '2026-10-12'), eq(mealEntries.meal, 'dinner'));
    await db.update(mealEntries).set({ cooked_at: 12345 }).where(dinner);
    const as = await signedInRequest();
    await as.post('/api/test/state', { scenario: 'uncooked' });
    expect((await db.select().from(mealEntries).where(dinner).get())?.cooked_at).toBeNull();
    await as.post('/api/test/state', {});
    expect((await db.select().from(mealEntries).where(dinner).get())?.cooked_at).toBe(12345);
  });
});
