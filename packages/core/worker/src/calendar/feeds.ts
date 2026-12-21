import { eq, inArray, lte, min } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { CalendarEvent, CalendarWarning, HouseholdConfig } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { calCacheEvents, calendarSubscriptions } from '../db/schema.ts';
import { decryptToken } from '../google/crypto.ts';
import { checkAddress, localMockOf, safeFetchText, SafeFetchError, type SafeFetchOptions } from '../lib/safe-fetch.ts';
import { addDays, dayOf, startOfDay } from '../lib/time.ts';
import { decodeEventId } from './ids.ts';
import { publish } from './model.ts';
import { MAX_FEED_EVENTS, parseFeed } from './ics.ts';
import { expandSeries, resolveEvent, type SeriesRow } from './series.ts';

/**
 * ICS subscriptions (table calendar_subscriptions): calendar feeds the household reads. Each feed's events are cached as
 * rows in cal_cache_events under the calendar id `ics:<subscription id>`, in the built-in calendar's shape (series, overrides),
 * so reads expand them the same way. Read only. A refresh is hourly (the household object's alarm, household/jobs.ts) with
 * conditional requests; an error backs the feed off up to a day, and the last good rows keep showing with a warning.
 */

/** The most subscriptions a household may have. */
export const MAX_SUBSCRIPTIONS = 10;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The last day of a series with no end: a master's cache row runs to here. */
const FAR_FUTURE = '9999-12-31';

export type SubRow = typeof calendarSubscriptions.$inferSelect;
type CacheRow = typeof calCacheEvents.$inferSelect;

export const feedCalendarId = (subscriptionId: string): string => `ics:${subscriptionId}`;
export const isFeedCalendar = (calendarId: string): boolean => calendarId.startsWith('ics:');

/** The address as the household sees it: its host and the last four characters. The whole address is a secret. */
export const maskedUrl = (s: Pick<SubRow, 'host' | 'tail'>): string => `${s.host}/…${s.tail}`;

/**
 * The address a subscription is stored under: `webcal://` read as `https://`, then checked by its text (https, port 443,
 * no credentials, a public host). Throws SafeFetchError with the reason.
 */
export function addressOf(raw: string, ownHost: string, localMock?: string): string {
  const https = raw.trim().replace(/^webcal:\/\//i, 'https://');
  checkAddress(https, ownHost, localMock);
  return https;
}

/** The stored form of an address: its host, and its last four characters (what the screens show). */
export const addressParts = (address: string): { host: string; tail: string } => ({
  host: new URL(address).hostname,
  tail: address.slice(-4),
});

/** A subscription's events as the calendar publishes them: ids in its calendar, its members, read only. */
function publishFeedEvent(raw: CalendarEvent, sub: SubRow): CalendarEvent {
  return {
    ...publish({ calendarId: feedCalendarId(sub.id), ical: null, event: raw }, sub.member_ids),
    source: 'ics',
    source_name: sub.name,
    read_only: true,
  };
}

/** The cached rows of one feed, as the built-in shape. */
function rowsOf(list: CacheRow[]): SeriesRow[] {
  return list.map((r) => r.data as SeriesRow);
}

export interface FeedRead {
  events: CalendarEvent[];
  warnings: CalendarWarning[];
  /** the oldest sync among the feeds read (null when none has synced) */
  cachedAt: number | null;
}

/** Every feed's events overlapping the inclusive days [from, to]. Never throws for a feed that failed: its warning says so. */
export async function feedRange(db: Db, tz: string, from: string, to: string): Promise<FeedRead> {
  const subs = await db.select().from(calendarSubscriptions).all();
  if (subs.length === 0) return { events: [], warnings: [], cachedAt: null };
  const lo = startOfDay(from, tz);
  const hi = startOfDay(addDays(to, 1), tz);
  const cached = await db
    .select()
    .from(calCacheEvents)
    .where(inArray(calCacheEvents.calendar_id, subs.map((s) => feedCalendarId(s.id))))
    .all();
  const events: CalendarEvent[] = [];
  const warnings: CalendarWarning[] = [];
  const stamps: number[] = [];
  for (const sub of subs) {
    const rows = rowsOf(cached.filter((r) => r.calendar_id === feedCalendarId(sub.id)));
    for (const ev of expandSeries(rows, lo, hi, tz)) events.push(publishFeedEvent(ev, sub));
    if (sub.last_synced_at !== null) stamps.push(sub.last_synced_at);
    if (sub.last_error === 'truncated') {
      warnings.push({ calendar_member: null, source: 'ics', source_name: sub.name, cached_at: sub.last_synced_at ?? undefined, message: `Only the first ${MAX_FEED_EVENTS} events of ${sub.name} are shown` });
    } else if (sub.last_error) {
      warnings.push({ calendar_member: null, source: 'ics', source_name: sub.name, cached_at: sub.last_synced_at ?? undefined, message: `Couldn't load ${sub.name}` });
    }
  }
  return { events, warnings, cachedAt: stamps.length ? Math.min(...stamps) : null };
}

/** One event of a feed by its client id (read only), or null. */
export async function feedEvent(db: Db, tz: string, id: string): Promise<CalendarEvent | null> {
  const ref = decodeEventId(id);
  if (!ref || !isFeedCalendar(ref.calendarId)) return null;
  const sub = await db.select().from(calendarSubscriptions).where(eq(calendarSubscriptions.id, ref.calendarId.slice('ics:'.length))).get();
  if (!sub) return null;
  const rows = rowsOf(await db.select().from(calCacheEvents).where(eq(calCacheEvents.calendar_id, ref.calendarId)).all());
  const ev = resolveEvent(rows, ref.eventId, tz);
  return ev ? publishFeedEvent(ev, sub) : null;
}

/** The soonest refresh of any feed (the household object's alarm), or null with no subscriptions. */
export async function nextFeedSync(db: Db): Promise<number | null> {
  const row = await db.select({ at: min(calendarSubscriptions.next_sync_at) }).from(calendarSubscriptions).get();
  return row?.at ?? null;
}

/** The feeds due for a refresh now. */
export const dueFeeds = (db: Db, now: number): Promise<SubRow[]> =>
  db.select().from(calendarSubscriptions).where(lte(calendarSubscriptions.next_sync_at, now)).all();

/** Why a fetch failed, as the short code a subscription shows. Never the address, a body or a header. */
function errorCode(err: unknown): string {
  if (!(err instanceof SafeFetchError)) return 'failed';
  switch (err.code) {
    case 'dns':
      return 'dns';
    case 'timeout':
      return 'timeout';
    case 'too_large':
      return 'too_large';
    case 'redirects':
      return 'redirects';
    case 'network':
      return 'unreachable';
    default:
      return 'refused';
  }
}

/** Waits an hour after the first failure, doubling, up to a day. */
const backoff = (failures: number): number => Math.min(DAY, HOUR * 2 ** Math.max(0, failures - 1));

/** The cache rows of one feed's parsed events: a master runs to the far future, an override or single event to its own end. */
function cacheRowsOf(rows: SeriesRow[], calendarId: string, tz: string, now: number) {
  return rows.map((r) => {
    const data = { ...r, calendar_id: calendarId };
    const span = r.rrule && !r.series_id
      ? { start_day: r.all_day ? r.start : dayOf(Date.parse(r.start), tz), end_day: FAR_FUTURE }
      : r.all_day
        ? { start_day: r.start, end_day: r.end > r.start ? addDays(r.end, -1) : r.start }
        : { start_day: dayOf(Date.parse(r.start), tz), end_day: dayOf(Math.max(Date.parse(r.start), Date.parse(r.end) - 1), tz) };
    return { calendar_id: calendarId, event_id: r.id, ical_uid: null, ...span, data, updated_at: now };
  });
}

export interface RefreshOptions extends Pick<SafeFetchOptions, 'fetchImpl' | 'resolve' | 'timeoutMs' | 'maxBytes'> {
  /** the app's own host, refused as a feed (default: PUBLIC_ORIGIN's host) */
  ownHost?: string;
}

/**
 * Fetches a feed and stores its events, or records why it failed (its rows stay: the last good ones keep showing). Never
 * throws. Returns the subscription's row as it now stands.
 */
export async function refreshFeed(
  env: { SESSION_KEY: string; PUBLIC_ORIGIN: string; ENV?: string },
  db: Db,
  sub: SubRow,
  household: HouseholdConfig,
  now: number,
  opts: RefreshOptions = {},
): Promise<SubRow> {
  const calendarId = feedCalendarId(sub.id);
  const fail = async (code: string): Promise<SubRow> => {
    const failures = sub.failures + 1;
    const next = { last_error: code, failures, next_sync_at: now + backoff(failures) };
    await db.update(calendarSubscriptions).set(next).where(eq(calendarSubscriptions.id, sub.id));
    return { ...sub, ...next };
  };
  try {
    const address = await decryptToken(sub.url_sealed, env.SESSION_KEY).catch(() => null);
    if (!address) return fail('unreadable');
    const ownHost = opts.ownHost ?? new URL(env.PUBLIC_ORIGIN).hostname;
    const conditional: Record<string, string> = {
      ...(sub.etag ? { 'if-none-match': sub.etag } : {}),
      ...(sub.last_modified ? { 'if-modified-since': sub.last_modified } : {}),
    };
    let res: Awaited<ReturnType<typeof safeFetchText>>;
    try {
      res = await safeFetchText(address, {
        ownHost,
        localMock: localMockOf(env),
        accept: 'text/calendar, text/plain;q=0.8, */*;q=0.1',
        headers: conditional,
        fetchImpl: opts.fetchImpl,
        resolve: opts.resolve,
        timeoutMs: opts.timeoutMs,
        maxBytes: opts.maxBytes,
      });
    } catch (err) {
      return fail(errorCode(err));
    }
    if (res.status === 304) {
      const next = { last_synced_at: now, last_error: sub.last_error === 'truncated' ? 'truncated' : null, failures: 0, next_sync_at: now + HOUR };
      await db.update(calendarSubscriptions).set(next).where(eq(calendarSubscriptions.id, sub.id));
      return { ...sub, ...next };
    }
    if (res.status !== 200) return fail(`http_${res.status}`);
    const parsed = await parseFeed(res.body, household.timezone);
    if (!parsed) return fail('not_a_calendar');
    const stmts: BatchItem<'sqlite'>[] = [db.delete(calCacheEvents).where(eq(calCacheEvents.calendar_id, calendarId))];
    for (const row of cacheRowsOf(parsed.rows as SeriesRow[], calendarId, household.timezone, now)) {
      stmts.push(db.insert(calCacheEvents).values(row));
    }
    await batchInOrder(db, stmts);
    const next = {
      last_synced_at: now,
      last_error: parsed.truncated ? 'truncated' : null,
      etag: res.etag,
      last_modified: res.lastModified,
      failures: 0,
      next_sync_at: now + HOUR,
    };
    await db.update(calendarSubscriptions).set(next).where(eq(calendarSubscriptions.id, sub.id));
    return { ...sub, ...next };
  } catch {
    // a failure this code did not expect: recorded by its type-free code, the feed is retried on backoff
    return fail('failed');
  }
}

/** Runs statements in batches of 50, each batch one transaction, in order. */
async function batchInOrder(db: Db, stmts: BatchItem<'sqlite'>[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += 50) {
    const piece = stmts.slice(i, i + 50);
    const [first, ...rest] = piece;
    if (first) await db.batch([first, ...rest]);
  }
}

/** The feeds due now, refreshed one after another (each one's failure is its own). Returns how many were due. */
export async function refreshDueFeeds(env: { SESSION_KEY: string; PUBLIC_ORIGIN: string; ENV?: string }, db: Db, household: HouseholdConfig, now: number, opts?: RefreshOptions): Promise<number> {
  const due = await dueFeeds(db, now);
  for (const sub of due) await refreshFeed(env, db, sub, household, now, opts);
  return due.length;
}

/** The subscription's view for the screens (its address masked). */
export function subscriptionView(s: SubRow): {
  id: string;
  name: string;
  url: string;
  color: string | null;
  member_ids: string[];
  added_by: string | null;
  last_synced_at: number | null;
  last_error: string | null;
} {
  return {
    id: s.id,
    name: s.name,
    url: maskedUrl(s),
    color: s.color,
    member_ids: s.member_ids,
    added_by: s.added_by,
    last_synced_at: s.last_synced_at,
    last_error: s.last_error,
  };
}
