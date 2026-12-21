import { and, eq, inArray } from 'drizzle-orm';
import type { HouseholdConfig } from '@fd/shared';
import { calendarSet, readCalendars } from './calendars.ts';
import { batched, chunks, knownEventIds, rowFor, upsertRow, upsertState, windowFor, inWindow, type CacheRow, type SyncState } from './store.ts';
import type { Db } from '../db/index.ts';
import { calCacheEvents, calSyncState } from '../db/schema.ts';
import { gapi, GoogleApiError } from '../google/api.ts';
import type { Connection, GoogleEnv } from '../google/store.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { addDays, dayOf, startOfDay, toIsoWithOffset } from '../lib/time.ts';
import { eventsUrl, type GEvent } from '../providers/google-calendar.ts';
import { SystemClock } from '../providers/mock-misc.ts';
import type { Clock } from '../providers/types.ts';

/**
 * The calendar cache sync (design doc "Calendar"): keeps cal_cache_events in step with Google for every configured
 * calendar, read with its owner's connection. The cron pass runs syncCalendarCache every 5 minutes.
 *
 *  - A calendar with a sync token and a window that is still today's is synced incrementally (events.list with syncToken,
 *    no time bounds, which Google requires). Changed events are upserted, cancelled ones and any that fell out of the
 *    window are deleted, then the new token is saved.
 *  - Otherwise (first run, the window moved a day, or no token) it is synced in full over the window: every instance
 *    expanded, the calendar's rows replaced, and the token saved from the last page.
 *  - 410 Gone (the token expired) drops to a full sync in the same pass. A cancelled event that is not in the cache
 *    (a series removed as a whole, say) also forces a full sync, since only that can drop its instances.
 *  - A failure is recorded in cal_sync_state.error, with the owner's status only (never a body, token or id). The rows
 *    keep the last good sync (synced_at). A calendar whose owner is not connected fails the same way.
 *
 * The first batch of a full sync clears the token, so a pass that dies part way leaves the calendar to be redone.
 */

/** Events per page asked of Google (its maximum). */
const PAGE = '250';
const MAX_PAGES = 50;

interface Listing {
  items: GEvent[];
  nextSyncToken: string | null;
}

/** Every page of an events.list, and the sync token from the last page. Capped so a bad page token cannot loop forever. */
async function listAll(env: GoogleEnv, conn: Connection, calendarId: string, params: Record<string, string>): Promise<Listing> {
  const items: GEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams(params);
    if (pageToken) q.set('pageToken', pageToken);
    const { data } = await gapi<{ items?: GEvent[]; nextPageToken?: string; nextSyncToken?: string }>(env, conn, {
      service: 'calendar',
      url: `${eventsUrl(calendarId)}?${q}`,
    });
    items.push(...(data?.items ?? []));
    if (!data?.nextPageToken) return { items, nextSyncToken: data?.nextSyncToken ?? null };
    pageToken = data.nextPageToken;
  }
  throw new GoogleApiError('calendar', 0);
}

/** Every calendar, one after another. Never throws: each calendar's failure is recorded on its own row. */
export async function syncCalendarCache(env: GoogleEnv, db: Db, household: HouseholdConfig, clock: Clock = new SystemClock(household.timezone)): Promise<void> {
  for (const calendarId of readCalendars(calendarSet(household))) await syncCalendar(env, db, household, calendarId, clock);
}

/** One calendar: incremental when it can be, else a full sync over the window. Failures are recorded, not thrown. */
export async function syncCalendar(env: GoogleEnv, db: Db, household: HouseholdConfig, calendarId: string, clock: Clock = new SystemClock(household.timezone)): Promise<void> {
  const owner = calendarSet(household).connections.get(calendarId) ?? household.primaryMember;
  const conn: Connection = { member: owner, primary: household.primaryMember };
  const tz = clock.timezone;
  const now = clock.now();
  const want = windowFor(dayOf(now, tz));
  try {
    const st = await db.select().from(calSyncState).where(eq(calSyncState.calendar_id, calendarId)).get();
    const canIncrement = !!st && st.sync_token !== null && st.window_from !== null && st.window_from >= want.from;
    if (canIncrement && (await incrementalSync(env, db, conn, calendarId, st, tz, now))) return;
    await fullSync(env, db, conn, calendarId, owner, want, tz, now);
  } catch (err) {
    const message = errorText(err);
    // the status only: never a body, token or id
    console.warn('calendar cache: sync failed', owner, message);
    await upsertState(db, { calendar_id: calendarId, owner_member: owner, error: message });
  }
}

const errorText = (err: unknown): string =>
  err instanceof GoogleNotConnected ? 'not connected' : err instanceof GoogleApiError ? err.message : 'sync failed';

/**
 * Applies the changes since the saved token. Returns false when it cannot (410 Gone, or a cancelled event we do not hold),
 * and the caller runs a full sync instead.
 */
async function incrementalSync(env: GoogleEnv, db: Db, conn: Connection, calendarId: string, st: SyncState, tz: string, now: number): Promise<boolean> {
  const window = { from: st.window_from!, to: st.window_to! };
  let listing: Listing;
  try {
    listing = await listAll(env, conn, calendarId, { singleEvents: 'true', maxResults: PAGE, timeZone: tz, syncToken: st.sync_token! });
  } catch (err) {
    if (err instanceof GoogleApiError && err.status === 410) return false;
    throw err;
  }
  const cancelled = listing.items.filter((e) => e.status === 'cancelled').map((e) => e.id);
  if (cancelled.length > 0) {
    const known = await knownEventIds(db, calendarId, cancelled);
    if (cancelled.some((id) => !known.has(id))) return false;
  }

  const upserts: CacheRow[] = [];
  const drop = [...cancelled];
  for (const e of listing.items) {
    if (e.status === 'cancelled') continue;
    if (e.eventType === 'birthday') {
      // Google's contact birthdays are not shown (the app has its own); drop any already cached
      drop.push(e.id);
      continue;
    }
    const row = rowFor(e, calendarId, tz, now);
    if (inWindow(row, window)) upserts.push(row);
    else drop.push(e.id);
  }

  const stmts = [
    ...chunks(drop).map((ids) => db.delete(calCacheEvents).where(and(eq(calCacheEvents.calendar_id, calendarId), inArray(calCacheEvents.event_id, ids)))),
    ...upserts.map((row) => upsertRow(db, row)),
    // last: a pass that dies part way keeps the old token, and the same changes are applied again next time
    db.update(calSyncState).set({ sync_token: listing.nextSyncToken, synced_at: now, error: null }).where(eq(calSyncState.calendar_id, calendarId)),
  ];
  await batched(db, stmts);
  return true;
}

/** Replaces the calendar's rows with every instance over the window, and saves the token from the last page. */
async function fullSync(env: GoogleEnv, db: Db, conn: Connection, calendarId: string, owner: string, want: { from: string; to: string }, tz: string, now: number): Promise<void> {
  const listing = await listAll(env, conn, calendarId, {
    singleEvents: 'true',
    maxResults: PAGE,
    timeZone: tz,
    timeMin: toIsoWithOffset(startOfDay(want.from, tz), tz),
    timeMax: toIsoWithOffset(startOfDay(addDays(want.to, 1), tz), tz),
  });
  const rows = listing.items.filter((e) => e.status !== 'cancelled' && e.eventType !== 'birthday').map((e) => rowFor(e, calendarId, tz, now));
  await batched(db, [
    // the token goes first: a pass that dies part way leaves none, so reads go live until a later pass succeeds
    db.delete(calCacheEvents).where(eq(calCacheEvents.calendar_id, calendarId)),
    upsertState(db, { calendar_id: calendarId, owner_member: owner, sync_token: null, window_from: want.from, window_to: want.to }),
    ...rows.map((row) => upsertRow(db, row)),
    db.update(calSyncState).set({ sync_token: listing.nextSyncToken, synced_at: now, error: null }).where(eq(calSyncState.calendar_id, calendarId)),
  ]);
}
