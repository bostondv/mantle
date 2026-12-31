import type { TimedMeal } from './meals.ts';

export interface CalendarEvent {
  id: string;
  calendar_id: string;
  title: string;
  /** ISO 8601 with offset for timed events, 'YYYY-MM-DD' for all-day */
  start: string;
  /** all-day: exclusive end date, as in Google */
  end: string;
  all_day: boolean;
  member_ids: string[];
  location?: string | null;
  notes?: string | null;
  rrule?: string | null;
  /** set on expanded occurrences of a recurring event: the master event id */
  series_id?: string | null;
  created_by?: string | null;
  /** 'meal': a planned meal on the family calendar (its own styling; members are empty). Only set on meal events. */
  kind?: 'meal' | 'birthday';
  /** meal events only: the planned slot it stands for. Meal events are read-only here: PATCH and DELETE answer 403 read_only. */
  meal_slot?: { date: string; meal: TimedMeal };
  /** meal events only: the Google colorId ('1'..'11'); the app maps it to a colour */
  color?: string;
  /** birthday events only: the age turned on this day. Birthdays are read-only, built from the members' birthdays (not in Google). */
  age?: number;
  /** Where the event is stored: the built-in calendar, a Google calendar, or an ICS subscription. Absent on birthdays. */
  source?: 'builtin' | 'google' | 'ics';
  /** ICS events only: the subscription's name. */
  source_name?: string;
  /** ICS events are read-only: PATCH and DELETE answer 403 read_only. */
  read_only?: boolean;
}

/** A member of an event, resolved against the household config. */
export interface EventMember {
  id: string;
  name: string;
  color: string;
}

/** An event as the screens show it. `members` is member_ids resolved to colours (empty = the whole family). */
export interface CalendarEventView extends CalendarEvent {
  members: EventMember[];
}

/**
 * A member's calendar that could not be read. Its events are left out (or, when it was cached, shown as last synced)
 * and the rest show; the family calendar failing fails the whole request instead, unless its last good rows are shown.
 */
export interface CalendarWarning {
  /** the member whose calendar it is; null for the family calendar, and for a subscription */
  calendar_member: string | null;
  /** true for the family calendar (calendar_member is null) */
  family?: boolean;
  /** when the rows shown with this warning were last synced (epoch ms); absent when none are shown */
  cached_at?: number;
  /** the source that could not be loaded when it is an ICS subscription ('ics') or Google ('google') */
  source?: 'google' | 'ics';
  /** the subscription's name when source is 'ics' */
  source_name?: string;
  message: string;
}

/**
 * GET /api/calendar/events?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive days, house time zone). Recurrences are expanded.
 * `calendar_members`: the ids of the members who can be put on an event. Every active member when the family calendar is
 * not a Google calendar (the built-in calendar takes any member); else the members with a calendar of their own.
 * `warnings`: sources that could not be loaded (a member's Google calendar, the family's, a subscription); the rest show.
 * `cached_at`: epoch ms of the oldest sync among the sources read from a cache (now when all were read live).
 */
export interface CalendarEventsResponse {
  from: string;
  to: string;
  events: CalendarEventView[];
  calendar_members: string[];
  warnings: CalendarWarning[];
  cached_at: number;
}

/** The fields a client sets on an event. */
export interface EventFields {
  title: string;
  /** ISO 8601 with offset for timed events, 'YYYY-MM-DD' for all-day (end exclusive) */
  start: string;
  end: string;
  all_day: boolean;
  /** Empty = the whole family. Members without a calendar can be kept on an event but not added to one. */
  member_ids: string[];
  location?: string | null;
  notes?: string | null;
  /** FREQ=DAILY, WEEKLY, MONTHLY or YEARLY; the RRULE: prefix is optional. DTSTART is `start`. */
  rrule?: string | null;
}

/** POST /api/calendar/events */
export interface CreateEventRequest extends EventFields {
  added_by?: string | null;
}
/** PATCH /api/calendar/events/:id?scope=this|following|all&date=YYYY-MM-DD */
export type PatchEventRequest = Partial<EventFields>;
export type EventScope = 'this' | 'following' | 'all';

/**
 * An ICS subscription: a calendar feed (an address that serves .ics) the household reads. Read only, refreshed hourly with
 * conditional requests, backed off on errors up to a day. The address is a secret: it is returned masked (its host and its
 * last four characters), on creation as well.
 */
export interface CalendarSubscription {
  id: string;
  name: string;
  /** the address, masked: host and the last four characters, e.g. 'calendar.example.com/…x7Qz' */
  url: string;
  color: string | null;
  /** the members the feed's events belong to (their colours show on them) */
  member_ids: string[];
  added_by: string | null;
  /** epoch ms of the last successful refresh, or null when it has never succeeded */
  last_synced_at: number | null;
  /**
   * Why the last refresh failed: a short code (refused, dns, redirects, timeout, unreachable, too_large, not_a_calendar,
   * http_<status>, unreadable, failed), never the address or a body. `truncated` when the feed had more events than are
   * kept (it still works).
   */
  last_error: string | null;
}

/** GET /api/calendar/subscriptions */
export interface CalendarSubscriptionsResponse {
  subscriptions: CalendarSubscription[];
  /** the most subscriptions a household may have */
  limit: number;
}

/** POST /api/calendar/subscriptions. `webcal://` addresses are read as https://. */
export interface CreateSubscriptionRequest {
  name: string;
  url: string;
  color?: string | null;
  member_ids?: string[];
}

/** PATCH /api/calendar/subscriptions/:id. A new address is checked and read at once. */
export type PatchSubscriptionRequest = Partial<CreateSubscriptionRequest>;
