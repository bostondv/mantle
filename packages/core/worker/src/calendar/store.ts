import { and, eq, inArray } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { CalendarEvent } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { calCacheEvents, calSyncState } from '../db/schema.ts';
import { addDays, dayOf } from '../lib/time.ts';
import { normalise, type GEvent } from '../providers/google-calendar.ts';

/**
 * The calendar read cache's rows (cal_cache_events, cal_sync_state). Written by calendar/sync.ts (the cron pass) and by
 * calendar/cache.ts (writes made through the app). A cache row is one Google event (one instance of a repeat), with its
 * members as tagged, so attribution is applied on read exactly as for a live read.
 */

export type CacheRow = typeof calCacheEvents.$inferInsert;
export type SyncState = typeof calSyncState.$inferSelect;

/** Days of each calendar kept in the cache, from today back and forward (house zone). */
export const WINDOW_BACK_DAYS = 30;
export const WINDOW_FWD_DAYS = 120;

/** The window a sync run keeps, for the day `today` ('YYYY-MM-DD', house zone). */
export const windowFor = (today: string) => ({ from: addDays(today, -WINDOW_BACK_DAYS), to: addDays(today, WINDOW_FWD_DAYS) });

/** Statements per D1 batch (each batch is one transaction). */
const BATCH = 50;

/**
 * First and last day (inclusive, house zone) an event touches. All-day ends are exclusive dates; timed ends are instants,
 * so an event ending exactly at midnight does not touch the next day (as in Today's onDay).
 */
export function spanOf(e: CalendarEvent, tz: string): { start_day: string; end_day: string } {
  if (e.all_day) return { start_day: e.start, end_day: e.end > e.start ? addDays(e.end, -1) : e.start };
  const s = Date.parse(e.start);
  const en = Date.parse(e.end);
  return { start_day: dayOf(s, tz), end_day: dayOf(Math.max(s, en - 1), tz) };
}

/** The cache row of one Google event as Google returned it (an instance, for a repeat). */
export function rowFor(raw: GEvent, calendarId: string, tz: string, updatedAt: number): CacheRow {
  const s = normalise(raw, calendarId, tz);
  return { calendar_id: calendarId, event_id: raw.id, ical_uid: s.ical, ...spanOf(s.event, tz), data: s.event, updated_at: updatedAt };
}

/** Does the row touch the window [from, to] (house days, inclusive)? */
export const inWindow = (row: CacheRow, w: { from: string; to: string }): boolean => row.end_day >= w.from && row.start_day <= w.to;

export const upsertRow = (db: Db, row: CacheRow) =>
  db
    .insert(calCacheEvents)
    .values(row)
    .onConflictDoUpdate({ target: [calCacheEvents.calendar_id, calCacheEvents.event_id], set: row });

export const upsertState = (db: Db, state: Partial<SyncState> & { calendar_id: string }) =>
  db.insert(calSyncState).values(state).onConflictDoUpdate({ target: calSyncState.calendar_id, set: state });

/** Splits a list into pieces of `n` (for IN lists and batches, which both have size limits). */
export function chunks<T>(xs: T[], n = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Runs writes in D1 batches of BATCH statements, in order. */
export async function batched(db: Db, stmts: BatchItem<'sqlite'>[]): Promise<void> {
  for (const piece of chunks(stmts)) {
    const [first, ...rest] = piece;
    if (first) await db.batch([first, ...rest]);
  }
}

/** The event_ids of `ids` that have a row in `calendarId`. */
export async function knownEventIds(db: Db, calendarId: string, ids: string[]): Promise<Set<string>> {
  const known = new Set<string>();
  for (const piece of chunks(ids)) {
    const rows = await db
      .select({ event_id: calCacheEvents.event_id })
      .from(calCacheEvents)
      .where(and(eq(calCacheEvents.calendar_id, calendarId), inArray(calCacheEvents.event_id, piece)))
      .all();
    for (const r of rows) known.add(r.event_id);
  }
  return known;
}
