/**
 * Contract tests against the real Google APIs. Skipped unless GOOGLE_CONTRACT=1. They need a test account, not the
 * family's: a test calendar and a test Tasks list in it, and its refresh token:
 *   GOOGLE_CONTRACT=1 GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... GOOGLE_REFRESH_TOKEN=... \
 *   GOOGLE_TEST_CALENDAR=<calendar id> GOOGLE_TEST_TASKLIST=<list id> npx vitest run --config packages/core/worker/vitest.config.ts google-contract
 * Everything written uses dates in 2031 and is deleted again at the end.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { HouseholdConfig } from '@fd/shared';
import { encryptToken } from '../src/google/crypto.ts';
import { saveAccount } from '../src/google/store.ts';
import { GoogleCalendarProvider } from '../src/providers/google-calendar.ts';
import { GoogleTasksProvider } from '../src/providers/google-tasks.ts';
import { env, PRIMARY, resetGoogle } from './google-fake.ts';

const cfg = ((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}) as Record<string, string | undefined>;
const on = cfg.GOOGLE_CONTRACT === '1';
const clock = { now: () => Date.now(), timezone: 'America/Toronto', fixed: false };

describe.skipIf(!on)('Google contract (real test calendar and list)', () => {
  beforeAll(async () => {
    Object.assign(env, { GOOGLE_CLIENT_ID: cfg.GOOGLE_CLIENT_ID ?? '', GOOGLE_CLIENT_SECRET: cfg.GOOGLE_CLIENT_SECRET ?? '' });
    await resetGoogle();
    await saveAccount(env.CACHE, 'morgan', {
      email: 'contract-test',
      scopes: [],
      refresh: await encryptToken(cfg.GOOGLE_REFRESH_TOKEN ?? '', env.SESSION_KEY),
      connected_at: 0,
    });
  });

  it('calendar: timed, all-day and repeating events round trip, and instances carry the series id', async () => {
    const household: HouseholdConfig = {
      name: 'Test',
      timezone: 'America/Toronto',
      primaryMember: 'morgan',
      location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
      groceryList: '',
      ...(cfg.GOOGLE_TEST_CALENDAR ? { calendar: cfg.GOOGLE_TEST_CALENDAR } : {}),
      members: [],
    };
    const cal = new GoogleCalendarProvider(env, clock, household);

    const timed = await cal.create({
      title: 'contract timed',
      start: '2031-01-15T10:00:00-05:00',
      end: '2031-01-15T10:30:00-05:00',
      all_day: false,
      member_ids: ['morgan'],
      notes: 'contract',
      added_by: 'morgan',
    });
    expect(timed).toMatchObject({ start: '2031-01-15T10:00:00-05:00', end: '2031-01-15T10:30:00-05:00', member_ids: ['morgan'], created_by: 'morgan' });
    expect((await cal.listRange('2031-01-15', '2031-01-15')).events.map((e) => e.id)).toContain(timed.id);

    const day = await cal.create({ title: 'contract day', start: '2031-01-20', end: '2031-01-21', all_day: true, member_ids: [] });
    expect(day).toMatchObject({ all_day: true, start: '2031-01-20', end: '2031-01-21' });

    const series = await cal.create({
      title: 'contract series',
      start: '2031-01-16T09:00:00-05:00',
      end: '2031-01-16T09:30:00-05:00',
      all_day: false,
      member_ids: [],
      rrule: 'FREQ=WEEKLY;COUNT=3',
    });
    const occurrences = (await cal.listRange('2031-01-16', '2031-01-31')).events;
    expect(occurrences.filter((e) => e.series_id === series.id).map((e) => e.id)).toEqual([
      `${series.id}@2031-01-16`,
      `${series.id}@2031-01-23`,
      `${series.id}@2031-01-30`,
    ]);

    expect((await cal.update(timed.id, { title: 'contract timed renamed' }))?.title).toBe('contract timed renamed');
    for (const id of [timed.id, day.id, series.id]) expect(await cal.remove(id)).toBe(true);
    expect(await cal.get(timed.id)).toBeNull();
  });

  it('tasks: a date-only due, ticked items last, cleared items gone', async () => {
    const list = cfg.GOOGLE_TEST_TASKLIST;
    if (!list) throw new Error('GOOGLE_TEST_TASKLIST is required for the Tasks contract');
    const tasks = new GoogleTasksProvider(env, PRIMARY);

    const item = await tasks.add(list, { title: 'contract item', due: '2031-01-15', notes: 'n' });
    expect(item).toMatchObject({ title: 'contract item', due: '2031-01-15', completed: false });
    expect(await tasks.update(list, item.id, { completed: true })).toMatchObject({ completed: true });
    expect((await tasks.items(list)).at(-1)?.id).toBe(item.id);

    expect(await tasks.clearCompleted(list)).toBeGreaterThanOrEqual(1);
    expect((await tasks.items(list)).some((i) => i.id === item.id)).toBe(false);
  });
});
