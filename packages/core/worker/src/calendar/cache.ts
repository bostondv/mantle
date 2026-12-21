import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type { CalendarEvent, CalendarWarning, CreateEventRequest, EventScope, HouseholdConfig, PatchEventRequest } from '@fd/shared';
import { attribute, calendarMemberIds, calendarSet, readCalendars, type CalendarSet } from './calendars.ts';
import { decodeEventId } from './ids.ts';
import { mergeSourced, type Sourced } from './model.ts';
import { rowFor, upsertRow, type SyncState } from './store.ts';
import { syncCalendar } from './sync.ts';
import type { Db } from '../db/index.ts';
import { calCacheEvents, calSyncState } from '../db/schema.ts';
import type { GoogleEnv } from '../google/store.ts';
import type { GoogleCalendarProvider } from '../providers/google-calendar.ts';
import { memberWarning } from '../providers/google-calendar.ts';
import type { CalendarProvider, CalendarRange, Clock, MealEventMark } from '../providers/types.ts';

/**
 * The Google calendar provider with its read cache (design doc "Calendar"). A calendar is read from its cache rows when
 * its sync is complete (it has a sync token and synced at least once) and the range is inside the window it was synced
 * for. Any other calendar is read live, and a calendar that has never been synced is synced in the background so the
 * next read has its rows.
 *
 * Writes go to Google first (the live provider), then the rows follow at once: a single event's row is re-read from
 * Google, and a repeat's calendar drops its token so the next pass re-expands it (no guessing at instances). Mock mode
 * does not use this (it reads the mock table directly).
 */
export class CachedCalendarProvider implements CalendarProvider {
  private cals: CalendarSet;

  constructor(
    private live: GoogleCalendarProvider,
    private db: Db,
    private env: GoogleEnv,
    private clock: Clock,
    private household: HouseholdConfig,
    /** runs a background task (a first sync); the default lets it finish on its own and drops its failure */
    private background: (task: Promise<unknown>) => void = (task) => void task.catch(() => {}),
  ) {
    this.cals = calendarSet(household);
  }

  /** Every calendar read at once: from its rows where the cache can serve the range, else live. */
  async listRange(from: string, to: string): Promise<CalendarRange> {
    const calendars = readCalendars(this.cals);
    const states = new Map(
      (await this.db.select().from(calSyncState).where(inArray(calSyncState.calendar_id, calendars)).all()).map((s) => [s.calendar_id, s]),
    );
    const events: Sourced[] = [];
    const warnings: CalendarWarning[] = [];
    const syncedAt: number[] = [];
    await Promise.all(
      calendars.map(async (calendarId) => {
        const st = states.get(calendarId);
        if (st && servable(st, from, to)) {
          events.push(...(await this.cachedEvents(calendarId, from, to)));
          syncedAt.push(st.synced_at!);
          // the last sync failed, so these rows are the last good ones: shown, and the calendar is flagged
          const owner = this.cals.owners.get(calendarId);
          if (st.error && calendarId === this.cals.family) warnings.push(familyWarning(st.error, st.synced_at!));
          else if (st.error && owner) warnings.push(memberWarning(this.household, owner));
          return;
        }
        if (!st) this.background(syncCalendar(this.env, this.db, this.household, calendarId, this.clock));
        try {
          events.push(...(await this.live.readCalendar(calendarId, from, to)));
        } catch (err) {
          warnings.push(this.live.warningFor(calendarId, err));
        }
      }),
    );
    return {
      events: mergeSourced(events, this.cals.family),
      warnings,
      cached_at: syncedAt.length > 0 ? Math.min(...syncedAt) : this.clock.now(),
    };
  }

  /** The rows of one calendar that touch [from, to], with members attributed as a live read does. */
  private async cachedEvents(calendarId: string, from: string, to: string): Promise<Sourced[]> {
    const rows = await this.db
      .select()
      .from(calCacheEvents)
      .where(and(eq(calCacheEvents.calendar_id, calendarId), lte(calCacheEvents.start_day, to), gte(calCacheEvents.end_day, from)))
      .all();
    return rows.map((r) => {
      const event = r.data as CalendarEvent;
      return { calendarId, ical: r.ical_uid, event: { ...event, member_ids: attribute(this.cals, calendarId, event.member_ids) } };
    });
  }

  async get(id: string): Promise<CalendarEvent | null> {
    return this.live.get(id);
  }

  /** The members an event can be put on: those with a calendar (the family calendar is Google here). */
  async bookable(): Promise<string[]> {
    return calendarMemberIds(this.household);
  }

  async create(input: CreateEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const ev = await this.live.create(input, mark);
    const ref = decodeEventId(ev.id)!;
    if (ev.rrule) await this.invalidate(ref.calendarId);
    else await this.reread(ref.calendarId, ref.eventId);
    return ev;
  }

  async update(id: string, patch: PatchEventRequest, scope?: EventScope, date?: string, mark?: MealEventMark): Promise<CalendarEvent | null> {
    const ref = decodeEventId(id);
    const before = await this.live.get(id);
    const ev = await this.live.update(id, patch, scope, date, mark);
    if (!ev) {
      if (ref) await this.dropped(ref);
      return ev;
    }
    const next = decodeEventId(ev.id)!;
    if (before?.rrule || ev.rrule) {
      // a repeat: its instances are re-expanded by the next pass
      if (ref) await this.invalidate(ref.calendarId);
      await this.invalidate(next.calendarId);
      return ev;
    }
    if (ref && (ref.calendarId !== next.calendarId || ref.eventId !== next.eventId)) await this.forget(ref.calendarId, ref.eventId);
    await this.reread(next.calendarId, next.eventId);
    return ev;
  }

  async remove(id: string): Promise<boolean> {
    const ref = decodeEventId(id);
    const ok = await this.live.remove(id);
    if (ref) await this.dropped(ref);
    return ok;
  }

  /**
   * An event that Google no longer has (removed, or gone when a write found it). A single event's row goes; anything else
   * (a series, or an event the cache does not hold as a single row) re-syncs its calendar, since only that drops instances.
   */
  private async dropped(ref: { calendarId: string; eventId: string }): Promise<void> {
    const row = await this.db
      .select({ data: calCacheEvents.data })
      .from(calCacheEvents)
      .where(and(eq(calCacheEvents.calendar_id, ref.calendarId), eq(calCacheEvents.event_id, ref.eventId)))
      .get();
    const data = row?.data as CalendarEvent | undefined;
    if (data && !data.rrule && !data.series_id) await this.forget(ref.calendarId, ref.eventId);
    else await this.invalidate(ref.calendarId);
  }

  /** Drops a calendar's token: its reads go live, and the next pass syncs it in full. */
  private async invalidate(calendarId: string): Promise<void> {
    await this.db.update(calSyncState).set({ sync_token: null }).where(eq(calSyncState.calendar_id, calendarId));
  }

  /** Re-reads one event from Google into its row (or removes the row if Google no longer has it). Falls back to invalidating. */
  private async reread(calendarId: string, eventId: string): Promise<void> {
    try {
      const raw = await this.live.fetchRaw(calendarId, eventId);
      if (!raw) return this.forget(calendarId, eventId);
      await upsertRow(this.db, rowFor(raw, calendarId, this.clock.timezone, this.clock.now()));
    } catch {
      await this.invalidate(calendarId);
    }
  }

  private async forget(calendarId: string, eventId: string): Promise<void> {
    await this.db.delete(calCacheEvents).where(and(eq(calCacheEvents.calendar_id, calendarId), eq(calCacheEvents.event_id, eventId)));
  }
}

/** The sync errors (calendar/sync.ts errorText) that mean Google will not show the calendar until someone reconnects. */
const RECONNECT = new Set(['not connected', 'google calendar 401', 'google calendar 403', 'google calendar 404']);

/** The family calendar's rows are shown from its last good sync, and the strip says why they are not newer. */
function familyWarning(error: string, cachedAt: number): CalendarWarning {
  return {
    calendar_member: null,
    family: true,
    cached_at: cachedAt,
    message: RECONNECT.has(error) ? 'Google needs reconnecting' : 'Google did not answer',
  };
}

/** Can the cache serve [from, to] for this calendar? It needs a complete sync (a token) that covers the range. */
function servable(st: SyncState, from: string, to: string): boolean {
  return st.sync_token !== null && st.synced_at !== null && st.window_from !== null && st.window_to !== null && from >= st.window_from && to <= st.window_to;
}
