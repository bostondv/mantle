import type { CalendarEvent, CalendarWarning, CreateEventRequest, EventScope, HouseholdConfig, PatchEventRequest } from '@fd/shared';
import { calendarMemberIds, calendarSet, readCalendars, writeCalendar, type CalendarSet } from '../calendar/calendars.ts';
import { isFeedCalendar, type FeedRead } from '../calendar/feeds.ts';
import { decodeEventId } from '../calendar/ids.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { BUILTIN_CALENDAR, type BuiltinCalendarProvider } from './builtin-calendar.ts';
import { familyFailureWarning, memberWarning } from './google-calendar.ts';
import type { CalendarProvider, CalendarRange, Clock, MealEventMark } from './types.ts';

/** PATCH or DELETE of an ICS subscription's event: those are read only (the route answers 403 read_only first). */
export class ReadOnlyEventError extends Error {
  constructor() {
    super('read only');
    this.name = 'ReadOnlyEventError';
  }
}

/** A new event for Google needs every member on it to have a calendar of their own (the route answers 400 noCalendar). */
export class NoCalendarError extends Error {
  constructor() {
    super('that member has no calendar, so they cannot be added to an event');
    this.name = 'NoCalendarError';
  }
}

/** The Google side: the mock table (ENV=local), or the live provider with its read cache (only when the Google client is set). */
export interface GoogleSide {
  provider: CalendarProvider;
  /** The adult's Google connection is live now (the mock: always). */
  connected(member: string): Promise<boolean>;
  /** Some adult's Google connection is live (the mock: always): the Google calendars are read at all. */
  anyConnected(): Promise<boolean>;
}

/** The ICS side: the household's subscriptions (calendar/feeds.ts, over the household's database). */
export interface FeedSide {
  range(from: string, to: string): Promise<FeedRead>;
  get(id: string): Promise<CalendarEvent | null>;
}

export interface HouseholdCalendarOptions {
  household: HouseholdConfig;
  clock: Clock;
  builtin: BuiltinCalendarProvider;
  /** null when Google is not configured on this server: the household's calendar is the built-in one and its subscriptions */
  google: GoogleSide | null;
  feeds: FeedSide;
}

const asGoogle = (e: CalendarEvent): CalendarEvent => ({ ...e, source: 'google' });

/**
 * The household's calendar (CALENDAR_PROVIDER): the built-in calendar, Google when an adult's connection is live, and the ICS
 * subscriptions. Reads merge every source. One that fails shows a warning and the rest still show. A calendar whose adult is
 * not connected shows nothing (and a warning), so disconnecting Google removes its events. A new event goes to Google only
 * when its target calendar is a Google calendar whose adult is connected, else to the built-in calendar. An event stays on
 * the source it was made on, so edits go where the event is. ICS events are read only.
 */
export class HouseholdCalendarProvider implements CalendarProvider {
  private cals: CalendarSet;

  constructor(private o: HouseholdCalendarOptions) {
    this.cals = calendarSet(o.household);
  }

  /** The adult whose Google connection reads and writes a calendar. */
  private holderOf(calendarId: string): string {
    return this.cals.connections.get(calendarId) ?? this.o.household.primaryMember;
  }

  /** Whether a calendar can be read and written now: the Google side exists and its adult is connected. */
  private async live(calendarId: string): Promise<boolean> {
    return this.o.google !== null && (await this.o.google.connected(this.holderOf(calendarId)));
  }

  async listRange(from: string, to: string): Promise<CalendarRange> {
    const [builtin, google, feeds] = await Promise.all([
      this.o.builtin.listRange(from, to),
      this.readGoogle(from, to),
      this.o.feeds.range(from, to),
    ]);
    const events = [...builtin.events, ...google.events, ...feeds.events].sort((a, b) => a.start.localeCompare(b.start));
    const stamps = [google.cachedAt, feeds.cachedAt].filter((n): n is number => n !== null);
    return {
      events,
      warnings: [...google.warnings, ...feeds.warnings],
      cached_at: stamps.length ? Math.min(...stamps) : this.o.clock.now(),
    };
  }

  /**
   * The Google calendars in range. Only those whose adult is connected contribute events (a cached calendar is served from
   * its rows, so the connection is checked here, not in the cache). Never throws: a failure is a warning.
   */
  private async readGoogle(from: string, to: string): Promise<{ events: CalendarEvent[]; warnings: CalendarWarning[]; cachedAt: number | null }> {
    const g = this.o.google;
    if (!g || !(await g.anyConnected())) return { events: [], warnings: [], cachedAt: null };
    const calendars = readCalendars(this.cals);
    const live = new Set<string>();
    for (const c of calendars) if (await this.live(c)) live.add(c);
    try {
      const range = await g.provider.listRange(from, to);
      const warnings = [...range.warnings];
      for (const c of calendars) {
        if (live.has(c)) continue;
        const owner = this.cals.owners.get(c);
        if (!owner && !warnings.some((w) => w.family)) warnings.push(familyFailureWarning(new GoogleNotConnected()));
        if (owner && !warnings.some((w) => w.calendar_member === owner)) warnings.push(memberWarning(this.o.household, owner));
      }
      const events = range.events.filter((e) => live.has(decodeEventId(e.id)?.calendarId ?? ''));
      return { events: events.map(asGoogle), warnings, cachedAt: range.cached_at };
    } catch (err) {
      console.warn('calendar: Google not read', err instanceof Error ? err.name : 'unknown');
      return { events: [], warnings: [familyFailureWarning(err)], cachedAt: null };
    }
  }

  async get(id: string): Promise<CalendarEvent | null> {
    const ref = decodeEventId(id);
    if (!ref) return null;
    if (ref.calendarId === BUILTIN_CALENDAR) return this.o.builtin.get(id);
    if (isFeedCalendar(ref.calendarId)) return this.o.feeds.get(id);
    if (!this.o.google || !(await this.live(ref.calendarId))) return null;
    const ev = await this.o.google.provider.get(id);
    return ev ? asGoogle(ev) : null;
  }

  async create(input: CreateEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const target = writeCalendar(this.cals, input.member_ids);
    if (!(await this.live(target)) || !this.o.google) return this.o.builtin.create(input, mark);
    if (input.member_ids.some((m) => !this.cals.memberCalendar.has(m))) throw new NoCalendarError();
    return asGoogle(await this.o.google.provider.create(input, mark));
  }

  async update(id: string, patch: PatchEventRequest, scope?: EventScope, date?: string, mark?: MealEventMark): Promise<CalendarEvent | null> {
    const ref = decodeEventId(id);
    if (!ref) return null;
    if (ref.calendarId === BUILTIN_CALENDAR) return this.o.builtin.update(id, patch, scope, date, mark);
    if (isFeedCalendar(ref.calendarId)) throw new ReadOnlyEventError();
    if (!this.o.google) return null;
    const ev = await this.o.google.provider.update(id, patch, scope, date, mark);
    return ev ? asGoogle(ev) : null;
  }

  async remove(id: string, scope?: EventScope, date?: string): Promise<boolean> {
    const ref = decodeEventId(id);
    if (!ref) return false;
    if (ref.calendarId === BUILTIN_CALENDAR) return this.o.builtin.remove(id, scope, date);
    if (isFeedCalendar(ref.calendarId)) throw new ReadOnlyEventError();
    return this.o.google ? this.o.google.provider.remove(id, scope, date) : false;
  }

  /**
   * The members an event can be put on: every active member when the family calendar is not on Google (the built-in
   * calendar takes anyone), else the members with a calendar of their own.
   */
  async bookable(): Promise<string[]> {
    return (await this.live(this.cals.family)) ? calendarMemberIds(this.o.household) : this.o.household.members.map((m) => m.id);
  }
}
