import type { CalendarEvent, CalendarWarning, CreateEventRequest, EventScope, HouseholdConfig, PatchEventRequest } from '@fd/shared';
import { attribute, calendarMemberIds, calendarSet, readCalendars, sameMembers, writeCalendar, type CalendarSet } from '../calendar/calendars.ts';
import { decodeEventId, eventMaster } from '../calendar/ids.ts';
import { mealFields, mergeSourced, publish, type Sourced } from '../calendar/model.ts';
import { gapi, GoogleApiError, gpaginate, seg } from '../google/api.ts';
import type { Connection, GoogleEnv } from '../google/store.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { memberById } from '../household.ts';
import { addDays, dayOf, isDay, startOfDay, toIsoWithOffset } from '../lib/time.ts';
import type { CalendarProvider, CalendarRange, Clock, MealEventMark } from './types.ts';

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

/** The events collection of a calendar (calendar/sync.ts pages it too). */
export const eventsUrl = (calendarId: string) => `${CALENDAR_API}/calendars/${seg(calendarId)}/events`;

/** Google's time shape: all-day uses `date` (end exclusive), timed uses `dateTime` plus the zone. */
interface GTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

/** The Calendar event fields this app reads or writes. */
export interface GEvent {
  id: string;
  /** the same for every copy of an event across calendars (and for each instance of a repeat) */
  iCalUID?: string;
  status?: string;
  /** 'birthday' for the contact birthdays Google adds to the primary calendar (the app shows its own, from Settings) */
  eventType?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: GTime;
  end?: GTime;
  recurrence?: string[];
  /** set on each instance returned with singleEvents=true: the series id */
  recurringEventId?: string;
  /** Google's event colour, '1' to '11' (the palette in packages/core/web/src/screens/calendar/cal.ts) */
  colorId?: string;
  extendedProperties?: { private?: Record<string, string> };
}

const gTime = (value: string, tz: string): GTime => (isDay(value) ? { date: value } : { dateTime: value, timeZone: tz });

/** The fd_members tag: member ids, comma-separated. */
const tagOf = (e: GEvent): string[] => {
  const v = e.extendedProperties?.private?.fd_members;
  return v ? v.split(',').filter(Boolean) : [];
};

/**
 * A Google event as read from `calendarId`, normalised, with its members as tagged (fd_members; the family when none).
 * An instance's id is `<series>@<day>`, the form the calendar routes split on. This is what the calendar cache stores,
 * so members are attributed when read (toSourced), never here.
 */
export function normalise(e: GEvent, calendarId: string, tz: string): Sourced {
  const priv = e.extendedProperties?.private ?? {};
  const allDay = !!e.start?.date;
  const start = allDay ? e.start!.date! : toIsoWithOffset(Date.parse(e.start!.dateTime!), tz);
  const end = allDay ? e.end?.date ?? addDays(start, 1) : toIsoWithOffset(Date.parse(e.end?.dateTime ?? e.start!.dateTime!), tz);
  const master = e.recurringEventId;
  const day = allDay ? start : dayOf(Date.parse(e.start!.dateTime!), tz);
  const rrule = e.recurrence?.find((l) => l.startsWith('RRULE:'))?.slice('RRULE:'.length) ?? null;
  // a meal event (fd_meal, written by meals/calendar-sync.ts) is the family's: no members, its own colour
  const meal = priv.fd_meal ? mealFields(priv.fd_meal, e.colorId) : {};
  return {
    calendarId,
    ical: e.iCalUID ?? null,
    event: {
      id: master ? `${master}@${day}` : e.id,
      calendar_id: calendarId,
      title: e.summary ?? '(No title)',
      start,
      end,
      all_day: allDay,
      member_ids: tagOf(e),
      location: e.location || null,
      notes: e.description || null,
      rrule: master ? null : rrule,
      ...(master ? { series_id: master } : {}),
      created_by: priv.fd_by || null,
      ...meal,
    },
  };
}

/**
 * A Google event as read from `calendarId`. Members come from the calendar's owner when it is a member's calendar,
 * else the fd_members tag; an event with neither is the whole family (member_ids = []).
 */
export function toSourced(e: GEvent, calendarId: string, c: CalendarSet, tz: string): Sourced {
  const s = normalise(e, calendarId, tz);
  return { ...s, event: { ...s.event, member_ids: attribute(c, calendarId, s.event.member_ids) } };
}

/** The warning for a member calendar that could not be read, named for its owner. */
export function memberWarning(h: HouseholdConfig, owner: string): CalendarWarning {
  const name = memberById(h, owner)?.name ?? owner;
  return { calendar_member: owner, message: `Couldn't load ${name}'s calendar` };
}

/** The warning for the family calendar when Google cannot give it: a reconnect when the connection is gone, else a retry. */
export function familyFailureWarning(err: unknown): CalendarWarning {
  return { calendar_member: null, family: true, source: 'google', message: err instanceof GoogleNotConnected ? 'Google needs reconnecting' : 'Google did not answer' };
}

export interface GoogleCalendarOptions {
  /**
   * The family calendar failing is a warning rather than a failed read. The household calendar sets this, so a failing
   * family calendar leaves the other sources (the built-in calendar, the member calendars) showing.
   */
  familyWarns?: boolean;
}

/**
 * Google Calendar as the CalendarProvider. Reads expand recurrences (singleEvents=true) across the family calendar
 * and every member calendar, and merge copies of the same event. Each calendar is read and written with the Google
 * connection of its adult (calendar/calendars.ts: the family calendar's is the primary's). Writes go to the calendar
 * writeCalendar picks. Repeating events are edited as a whole series (the routes allow scope=all only).
 */
export class GoogleCalendarProvider implements CalendarProvider {
  private cals: CalendarSet;
  private primary: string;

  constructor(
    private env: GoogleEnv,
    private clock: Clock,
    private household: HouseholdConfig,
    private options: GoogleCalendarOptions = {},
  ) {
    this.cals = calendarSet(household);
    this.primary = household.primaryMember;
  }

  /** The members an event can be put on: those with a calendar (the family calendar is Google here). */
  async bookable(): Promise<string[]> {
    return calendarMemberIds(this.household);
  }

  private events = eventsUrl;

  /** The adult whose connection reads and writes `calendarId`. */
  private memberOf(calendarId: string): string {
    return this.cals.connections.get(calendarId) ?? this.primary;
  }

  private conn(calendarId: string): Connection {
    return { member: this.memberOf(calendarId), primary: this.primary };
  }

  /** One calendar's events overlapping the inclusive days [from, to], expanded. Throws when Google refuses it. */
  async readCalendar(calendarId: string, from: string, to: string): Promise<Sourced[]> {
    const tz = this.clock.timezone;
    const params = {
      timeMin: toIsoWithOffset(startOfDay(from, tz), tz),
      timeMax: toIsoWithOffset(startOfDay(addDays(to, 1), tz), tz),
      singleEvents: 'true',
      orderBy: 'startTime',
      timeZone: tz,
      maxResults: '250',
    };
    const items = await gpaginate<GEvent>(this.env, this.conn(calendarId), 'calendar', this.events(calendarId), params);
    return items.filter((e) => e.status !== 'cancelled' && e.eventType !== 'birthday').map((e) => toSourced(e, calendarId, this.cals, tz));
  }

  /**
   * The warning for a calendar that could not be read. A member's calendar that fails (refused, not found, its owner not
   * connected, or anything else) is left out with a warning; the family calendar failing rethrows and fails the call.
   */
  warningFor(calendarId: string, err: unknown): CalendarWarning {
    const owner = this.cals.owners.get(calendarId);
    // the status only: never a body, token or id
    const status = err instanceof GoogleApiError ? err.status : err instanceof GoogleNotConnected ? 'not connected' : 'error';
    if (!owner) {
      if (!this.options.familyWarns) throw err;
      console.warn('calendar: family calendar not loaded', status);
      return familyFailureWarning(err);
    }
    console.warn('calendar: member calendar not loaded', owner, status);
    return memberWarning(this.household, owner);
  }

  /** Every calendar read at once, live. */
  async listRange(from: string, to: string): Promise<CalendarRange> {
    const warnings: CalendarWarning[] = [];
    const lists = await Promise.all(
      readCalendars(this.cals).map(async (calendarId) => {
        try {
          return await this.readCalendar(calendarId, from, to);
        } catch (err) {
          warnings.push(this.warningFor(calendarId, err));
          return [];
        }
      }),
    );
    return { events: mergeSourced(lists.flat(), this.cals.family), warnings, cached_at: this.clock.now() };
  }

  /** The stored event (a series master, with its RRULE), from its id or any occurrence's. */
  async get(id: string): Promise<CalendarEvent | null> {
    const ref = decodeEventId(id);
    if (!ref) return null;
    const raw = await this.fetchRaw(ref.calendarId, eventMaster(ref.eventId));
    return raw ? publish(toSourced(raw, ref.calendarId, this.cals, this.clock.timezone)) : null;
  }

  /** The event as Google holds it, or null when it is gone. Used by the calendar cache after a write. */
  async fetchRaw(calendarId: string, id: string): Promise<GEvent | null> {
    const { status, data } = await gapi<GEvent>(this.env, this.conn(calendarId), {
      service: 'calendar',
      url: `${this.events(calendarId)}/${seg(id)}`,
      allow: [404, 410],
    });
    return status === 404 || status === 410 ? null : (data ?? null);
  }

  async create(input: CreateEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const tz = this.clock.timezone;
    const calendarId = writeCalendar(this.cals, input.member_ids);
    const priv: Record<string, string> = { fd_members: input.member_ids.join(',') };
    if (input.added_by) priv.fd_by = input.added_by;
    if (mark) priv.fd_meal = mark.key;
    const { data } = await gapi<GEvent>(this.env, this.conn(calendarId), {
      service: 'calendar',
      method: 'POST',
      url: this.events(calendarId),
      body: {
        summary: input.title,
        location: input.location || undefined,
        description: input.notes || undefined,
        start: gTime(input.start, tz),
        end: gTime(input.end, tz),
        recurrence: input.rrule ? [`RRULE:${input.rrule}`] : undefined,
        colorId: mark?.colorId,
        extendedProperties: { private: priv },
      },
    });
    return publish(toSourced(data!, calendarId, this.cals, tz));
  }

  /**
   * PATCH only what changed. The stored private properties are read first so fd_by (and fd_meal) survive: a PATCH
   * replaces the whole private map. When the members change and the event belongs on another calendar, it moves there:
   * Google moves it in place (events.move) when both calendars are the same connection's; across two connections it is
   * copied to the new calendar and the original removed, since Google cannot move an event between accounts.
   */
  async update(id: string, patch: PatchEventRequest, _scope?: EventScope, _date?: string, mark?: MealEventMark): Promise<CalendarEvent | null> {
    const tz = this.clock.timezone;
    const ref = decodeEventId(id);
    if (!ref) return null;
    const master = eventMaster(ref.eventId);
    let latest = await this.fetchRaw(ref.calendarId, master);
    if (!latest) return null;
    const current = toSourced(latest, ref.calendarId, this.cals, tz);

    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body.summary = patch.title;
    if (patch.location !== undefined) body.location = patch.location ?? '';
    if (patch.notes !== undefined) body.description = patch.notes ?? '';
    if (patch.start !== undefined) body.start = gTime(patch.start, tz);
    if (patch.end !== undefined) body.end = gTime(patch.end, tz);
    if (patch.rrule !== undefined) body.recurrence = patch.rrule ? [`RRULE:${patch.rrule}`] : [];
    if (patch.member_ids !== undefined || mark) {
      const priv: Record<string, string> = { ...latest.extendedProperties?.private };
      if (patch.member_ids !== undefined) priv.fd_members = patch.member_ids.join(',');
      if (mark) {
        body.colorId = mark.colorId;
        priv.fd_meal = mark.key;
      }
      body.extendedProperties = { private: priv };
    }

    let calendarId = ref.calendarId;
    let eventId = master;
    const target = patch.member_ids !== undefined && !sameMembers(patch.member_ids, current.event.member_ids) ? writeCalendar(this.cals, patch.member_ids) : calendarId;
    if (target !== calendarId) {
      if (this.memberOf(target) === this.memberOf(calendarId)) {
        const moved = await gapi<GEvent>(this.env, this.conn(calendarId), {
          service: 'calendar',
          method: 'POST',
          url: `${this.events(calendarId)}/${seg(master)}/move?destination=${seg(target)}`,
          allow: [404],
        });
        if (!moved.data) return null;
        latest = moved.data;
        calendarId = target;
        eventId = moved.data.id;
      } else {
        const copied = await this.copyAcross(ref.calendarId, master, target, latest, body);
        return publish(toSourced(copied, target, this.cals, tz));
      }
    }

    if (Object.keys(body).length === 0) return publish(toSourced(latest, calendarId, this.cals, tz));
    const { data } = await gapi<GEvent>(this.env, this.conn(calendarId), {
      service: 'calendar',
      method: 'PATCH',
      url: `${this.events(calendarId)}/${seg(eventId)}`,
      body,
      allow: [404],
    });
    return data ? publish(toSourced(data, calendarId, this.cals, tz)) : null;
  }

  /**
   * An event moving to a calendar of another connection: created there with its fields and the patch applied, then the
   * original removed. Its id changes (the caller gets the new one). Repeats keep their RRULE.
   */
  private async copyAcross(fromCalendar: string, fromId: string, target: string, latest: GEvent, patch: Record<string, unknown>): Promise<GEvent> {
    const { data } = await gapi<GEvent>(this.env, this.conn(target), {
      service: 'calendar',
      method: 'POST',
      url: this.events(target),
      body: {
        summary: latest.summary,
        location: latest.location,
        description: latest.description,
        start: latest.start,
        end: latest.end,
        recurrence: latest.recurrence,
        colorId: latest.colorId,
        extendedProperties: latest.extendedProperties,
        ...patch,
      },
    });
    await gapi(this.env, this.conn(fromCalendar), {
      service: 'calendar',
      method: 'DELETE',
      url: `${this.events(fromCalendar)}/${seg(fromId)}`,
      allow: [404, 410],
    });
    return data!;
  }

  /** Deleting a series removes every occurrence. */
  async remove(id: string): Promise<boolean> {
    const ref = decodeEventId(id);
    if (!ref) return false;
    const { status } = await gapi(this.env, this.conn(ref.calendarId), {
      service: 'calendar',
      method: 'DELETE',
      url: `${this.events(ref.calendarId)}/${seg(eventMaster(ref.eventId))}`,
      allow: [404, 410],
    });
    return status !== 404 && status !== 410;
  }
}
