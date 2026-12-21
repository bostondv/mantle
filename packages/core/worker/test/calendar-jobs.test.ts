import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { feedCalendarId } from '../src/calendar/feeds.ts';
import { getDb } from '../src/db/index.ts';
import { calCacheEvents, calendarSubscriptions } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { encryptToken } from '../src/google/crypto.ts';
import { runFeeds, runSync, type JobContext } from '../src/household/jobs.ts';
import type { KvStore } from '../src/household/kv.ts';
import { ICS_MIN_WAIT, icsDue, nextAlarm, type AlarmState, zonedInstant } from '../src/household/schedule.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { env } from './helpers.ts';

/**
 * The hourly ICS refresh (household/jobs.ts runFeeds, household/schedule.ts): the job reads only the feeds whose time has
 * come, sends the stored validators, and the alarm wakes for the soonest of them, never sooner than five minutes. The web is
 * stubbed as in calendar-feeds.test.ts.
 */
const db = getDb(env.DB);
const HOUR = 3_600_000;
/** The local clock: Mon 2026-10-12 15:20 Toronto. */
const NOW = Date.UTC(2026, 9, 12, 19, 20);
const TZ = 'America/Toronto';
const FEED = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:due-1@example.org', 'DTSTART:20260305T140000Z', 'DTEND:20260305T150000Z', 'SUMMARY:Due event', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

let asked: string[];
let sentIfNoneMatch: (string | null)[];

beforeEach(async () => {
  asked = [];
  sentIfNoneMatch = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    asked.push(url.href);
    if (url.hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] });
    }
    sentIfNoneMatch.push(new Headers(init?.headers).get('if-none-match'));
    return new Response(FEED, { status: 200, headers: { etag: '"d1"' } });
  });
  await db.delete(calendarSubscriptions);
  await db.delete(calCacheEvents);
  await subscription('sub-due', 'dd11', 0);
  await subscription('sub-later', 'ee22', NOW + 3 * HOUR);
});
afterEach(() => vi.restoreAllMocks());

async function subscription(id: string, tail: string, nextSyncAt: number) {
  await db.insert(calendarSubscriptions).values({
    id,
    name: id,
    url_sealed: await encryptToken(`https://feeds.example.com/${id}.ics?key=${tail}`, env.SESSION_KEY),
    host: 'feeds.example.com',
    tail,
    color: null,
    member_ids: ['felix'],
    added_by: null,
    created_at: NOW,
    last_synced_at: null,
    last_error: null,
    etag: null,
    last_modified: null,
    next_sync_at: nextSyncAt,
    failures: 0,
  });
}

const rowOf = (id: string) => db.select().from(calendarSubscriptions).where(eq(calendarSubscriptions.id, id)).get();

/** The job's context, with settings overridden for the test. The jobs under test read no key-value store, so it is left out. */
function jobAt(now: number, over: Partial<Env> = {}): JobContext {
  return { db, env: { ...env, ...over } as unknown as Env, kv: undefined as unknown as KvStore, now: () => now, plan: SELF_ENTITLEMENTS };
}

describe('the hourly ICS job', () => {
  it('refreshes the feeds that are due, and leaves the rest until their time', async () => {
    const report = await runFeeds(jobAt(NOW));
    expect(report.job).toBe('ics');

    expect(await rowOf('sub-due')).toMatchObject({ last_synced_at: NOW, next_sync_at: NOW + HOUR, etag: '"d1"', last_error: null });
    expect((await db.select().from(calCacheEvents).where(eq(calCacheEvents.calendar_id, feedCalendarId('sub-due'))).all()).length).toBe(1);

    expect(await rowOf('sub-later')).toMatchObject({ last_synced_at: null, next_sync_at: NOW + 3 * HOUR });
    expect(asked.some((u) => u.includes('sub-later'))).toBe(false);
  });

  it('the next hourly run reads the due feed again with the stored validator', async () => {
    await runFeeds(jobAt(NOW));
    expect(sentIfNoneMatch).toEqual([null]);
    await runFeeds(jobAt(NOW + HOUR));
    expect(sentIfNoneMatch).toEqual([null, '"d1"']);
    expect(await rowOf('sub-due')).toMatchObject({ last_synced_at: NOW + HOUR, next_sync_at: NOW + 2 * HOUR });
  });
});

describe('the alarm for the feeds', () => {
  const state = (over: Partial<AlarmState> = {}): AlarmState => ({ timezone: TZ, googleConnected: false, lastNightly: NOW - HOUR, icsNextAt: null, ...over });
  const nightly = zonedInstant(TZ, 2026, 10, 13, 3, 0);

  it('wakes for the soonest feed refresh, and never sooner than five minutes', () => {
    expect(nextAlarm(state({ icsNextAt: NOW + 2 * HOUR }), NOW)).toBe(NOW + 2 * HOUR);
    expect(nextAlarm(state({ icsNextAt: NOW - HOUR }), NOW)).toBe(NOW + ICS_MIN_WAIT);
  });

  it('without feeds, wakes for the nightly run only', () => {
    expect(nextAlarm(state({ icsNextAt: null }), NOW)).toBe(nightly);
  });

  it('a feed due now is due, and one due later is not', () => {
    expect(icsDue(state({ icsNextAt: NOW }), NOW)).toBe(true);
    expect(icsDue(state({ icsNextAt: NOW + 1 }), NOW)).toBe(false);
    expect(icsDue(state({ icsNextAt: null }), NOW)).toBe(false);
  });
});

describe('the five-minute sync and the tasks', () => {
  it('runs no tasks part while no adult is connected to Google: tasks sync is off', async () => {
    const report = await runSync(jobAt(NOW, { TASKS_PROVIDER: 'google' }));
    expect(report.job).toBe('sync');
    expect(report.parts.map((p) => p.name)).toEqual(['meals-calendar']);
  });

  it('runs the tasks parts with the mock tasks provider, which needs no connection', async () => {
    const report = await runSync(jobAt(NOW, { TASKS_PROVIDER: 'mock' }));
    expect(report.parts.map((p) => p.name)).toEqual(['chores-tasks', 'lists', 'member-chores', 'meals-calendar']);
  });
});
