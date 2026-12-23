import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { etag } from 'hono/etag';
import { RRule } from 'rrule';
import { z } from 'zod';
import type { CalendarEventsResponse, CreateEventRequest, HouseholdConfig, PatchEventRequest } from '@fd/shared';
import { birthdayEvents } from '../calendar/birthdays.ts';
import { calendarSet, readCalendars } from '../calendar/calendars.ts';
import { isFeedCalendar } from '../calendar/feeds.ts';
import { decodeEventId } from '../calendar/ids.ts';
import { view } from '../calendar/view.ts';
import { BUILTIN_CALENDAR, MissingDayError } from '../providers/builtin-calendar.ts';
import { NoCalendarError } from '../providers/household-calendar.ts';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';
import { actorOf } from '../meals/store.ts';
import { addDays, dayOf, isDay, toIsoWithOffset, wallTime, zonedToInstant } from '../lib/time.ts';
import { subscriptionRoutes } from './subscriptions.ts';

/**
 * Calendar (plan section 2): the household's calendar. The built-in calendar, Google and ICS subscriptions read together
 * (providers/household-calendar.ts).
 *  - GET    /api/calendar/events?from=&to=  (CalendarEventsResponse; recurrences expanded; birthdays from the members; etag)
 *  - POST   /api/calendar/events            (CreateEventRequest)
 *  - PATCH  /api/calendar/events/:id?scope=this|following|all&date=YYYY-MM-DD  (PatchEventRequest)
 *  - DELETE /api/calendar/events/:id?scope=this|following|all&date=YYYY-MM-DD
 *  - /api/calendar/subscriptions (routes/subscriptions.ts)
 * Event ids name their calendar (calendar/ids.ts); an id for a calendar this household does not read is a 400.
 * Repeats: the built-in calendar edits by scope (this, following, all). Google events and the mock support scope=all only
 * (501 for the others). ICS events and planned meals are read only: PATCH and DELETE answer 403 read_only.
 * Birthdays (kind 'birthday', calendar/birthdays.ts) are built on each read and are read only: their ids have no '.', so
 * PATCH and DELETE refuse them as unknown ids.
 */
export const calendarRoutes = new Hono<AppEnv>();

/** Longest range one GET expands, both ends inclusive. */
const MAX_RANGE_DAYS = 366;
const REPEATS = new Set([RRule.YEARLY, RRule.MONTHLY, RRule.WEEKLY, RRule.DAILY]);

const isRealDay = (s: string): boolean => {
  if (!isDay(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const isoDateTime = z.iso.datetime({ offset: true });

/** 'YYYY-MM-DD' that exists. Also used by the lists routes for due dates. */
export const day = z.string().refine(isRealDay, 'expected a real date, YYYY-MM-DD');
const memberId = z.string().min(1).max(40);

/** True when any id is not a member of the household (checked in the handlers, against the request's household). */
const unknownMember = (h: HouseholdConfig, ids: (string | null | undefined)[]) =>
  ids.some((id) => id != null && memberById(h, id) === undefined);

/**
 * The calendar and event of a client event id, or null when it names no calendar this household has. The built-in calendar
 * and subscriptions are this household's own by their rows, so any such id is looked up (a missing one is a 404).
 */
function eventRef(h: HouseholdConfig, id: string): { calendarId: string; eventId: string } | null {
  const ref = decodeEventId(id);
  if (!ref) return null;
  if (ref.calendarId === BUILTIN_CALENDAR || isFeedCalendar(ref.calendarId)) return ref;
  return readCalendars(calendarSet(h)).includes(ref.calendarId) ? ref : null;
}

const badEventId = (c: Context) => c.json({ error: 'invalid_request', message: 'unknown event id' }, 400);
const noCalendar = (c: Context) => c.json({ error: 'invalid_request', message: 'that member has no calendar, so they cannot be added to an event' }, 400);
const notSupported = (c: Context) => c.json({ error: 'scope_not_supported', message: 'repeating events support scope=all only' }, 501);
const readOnly = (c: Context) => c.json({ error: 'read_only', message: 'this event comes from a subscribed calendar and cannot be changed here' }, 403);
const mealEvent = (c: Context) => c.json({ error: 'read_only', message: 'this is a planned meal: change it in meal planning' }, 403);
const needsDay = (c: Context) => c.json({ error: 'invalid_request', message: 'this and following need the day of the occurrence (date=YYYY-MM-DD)' }, 400);

/** Only the FREQ values we expand: a fine FREQ (SECONDLY, HOURLY) over a year is too many occurrences. */
function validRrule(s: string): boolean {
  if (/DTSTART|[\r\n]/i.test(s)) return false;
  try {
    const opts = RRule.parseString(s);
    if (opts.freq === undefined || !REPEATS.has(opts.freq)) return false;
    new RRule({ ...opts, dtstart: new Date(0) });
    return true;
  } catch {
    return false;
  }
}

const rrule = z
  .string()
  .trim()
  .max(300)
  .transform((s) => s.replace(/^RRULE:/i, ''))
  .refine(validRrule, 'repeat must be a DAILY, WEEKLY, MONTHLY or YEARLY rule');

const eventFields = {
  title: z.string().trim().min(1).max(200),
  start: z.string().max(40),
  end: z.string().max(40),
  all_day: z.boolean(),
  member_ids: z
    .array(memberId)
    .max(10)
    .transform((ids) => [...new Set(ids)]),
  location: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  rrule: rrule.nullable().optional(),
};

const createBody = z.object({
  ...eventFields,
  added_by: memberId.nullable().optional(),
});
const patchBody = z.object(eventFields).partial().refine((b) => Object.keys(b).length > 0, 'nothing to change');
const rangeQuery = z
  .object({ from: day, to: day })
  .refine((q) => q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) < MAX_RANGE_DAYS * 86_400_000, `from must be on or before to, at most ${MAX_RANGE_DAYS} days apart`);
const scopeQuery = z.object({ scope: z.enum(['this', 'following', 'all']).default('all'), date: day.optional() });
const eventParam = z.object({ id: z.string().min(1).max(400) });

/** 400 with a code and the first problem. */
const badRequest = (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error?.issues[0]?.message ?? 'invalid' }, 400);
};

/** Dates for an all-day (exclusive end, 'YYYY-MM-DD') or timed (ISO with offset) event, in house form. */
function houseTimes(allDay: boolean, start: string, end: string, tz: string): { start: string; end: string } | { error: string } {
  if (allDay) {
    if (!isRealDay(start) || !isRealDay(end)) return { error: 'all-day events need YYYY-MM-DD dates' };
    if (end <= start) return { error: 'end must be after start (the end date of an all-day event is exclusive)' };
    return { start, end };
  }
  if (!isoDateTime.safeParse(start).success || !isoDateTime.safeParse(end).success) {
    return { error: 'timed events need ISO 8601 times with an offset' };
  }
  const s = Date.parse(start);
  const e = Date.parse(end);
  if (e <= s) return { error: 'end must be after start' };
  return { start: toIsoWithOffset(s, tz), end: toIsoWithOffset(e, tz) };
}

/**
 * A client edits an occurrence it saw on screen (`date` = that occurrence's day), but the stored event is the
 * series master. Shift start/end back by the occurrence-to-master distance so editing the 4th Wednesday's time
 * doesn't move the whole series to that Wednesday.
 */
function toMasterTimes(
  body: { start?: string; end?: string },
  masterStart: string,
  occurrenceDay: string | undefined,
  tz: string,
): { start?: string; end?: string } {
  if (!occurrenceDay) return body;
  const delta = Math.round((Date.parse(occurrenceDay) - Date.parse(masterStart.slice(0, 10))) / 86_400_000);
  if (delta === 0) return body;
  const shift = (s: string | undefined) => {
    if (s === undefined) return undefined;
    if (isRealDay(s)) return addDays(s, -delta);
    const ts = Date.parse(s);
    if (!isoDateTime.safeParse(s).success) return s; // left for houseTimes to reject
    const w = wallTime(ts, tz);
    return toIsoWithOffset(zonedToInstant(addDays(dayOf(ts, tz), -delta), w.h, w.mi, tz, w.s), tz);
  };
  return { start: shift(body.start), end: shift(body.end) };
}

/** Polled reads: the browser keeps its copy and revalidates, so an unchanged poll is a 304. */
const revalidate = (c: Context<AppEnv>) => c.header('cache-control', 'private, no-cache');

calendarRoutes.get('/events', etag(), zValidator('query', rangeQuery, badRequest), async (c) => {
  revalidate(c);
  const { from, to } = c.req.valid('query');
  const cal = c.var.providers.calendar;
  const range = await cal.listRange(from, to);
  const body: CalendarEventsResponse = {
    from,
    to,
    events: [...birthdayEvents(c.var.household, from, to), ...range.events.map((ev) => view(ev, c.var.household))],
    calendar_members: await cal.bookable(),
    warnings: range.warnings,
    cached_at: range.cached_at,
  };
  return c.json(body);
});

calendarRoutes.post('/events', zValidator('json', createBody, badRequest), async (c) => {
  const body = c.req.valid('json');
  if (unknownMember(c.var.household, [...body.member_ids, body.added_by])) return c.json({ error: 'invalid_request', message: 'unknown member' }, 400);
  const times = houseTimes(body.all_day, body.start, body.end, c.var.providers.clock.timezone);
  if ('error' in times) return c.json({ error: 'invalid_times', message: times.error }, 400);
  const input: CreateEventRequest = { ...body, ...times, added_by: actorOf(c.var.session, body.added_by) };
  try {
    const ev = await c.var.providers.calendar.create(input);
    return c.json(view(ev, c.var.household), 201);
  } catch (err) {
    // a Google event needs every member on it to have a calendar; the built-in calendar takes anyone
    if (err instanceof NoCalendarError) return noCalendar(c);
    throw err;
  }
});

calendarRoutes.patch(
  '/events/:id',
  zValidator('param', eventParam, badRequest),
  zValidator('query', scopeQuery, badRequest),
  zValidator('json', patchBody, badRequest),
  async (c) => {
    const { id } = c.req.valid('param');
    const { scope, date } = c.req.valid('query');
    const body = c.req.valid('json');
    if (!eventRef(c.var.household, id)) return badEventId(c);
    if (body.member_ids && unknownMember(c.var.household, body.member_ids)) return c.json({ error: 'invalid_request', message: 'unknown member' }, 400);
    const cal = c.var.providers.calendar;
    const tz = c.var.providers.clock.timezone;
    const current = await cal.get(id);
    if (!current) return c.json({ error: 'not_found' }, 404);
    if (current.read_only) return readOnly(c);
    if (current.kind === 'meal') return mealEvent(c);
    const builtin = current.source === 'builtin';
    if (current.rrule && !builtin && scope !== 'all') return notSupported(c);
    // a Google event: a member already on it may stay without a calendar, but adding one needs a calendar
    if (!builtin && body.member_ids?.some((m) => !current.member_ids.includes(m) && !calendarSet(c.var.household).memberCalendar.has(m))) {
      return noCalendar(c);
    }
    // a repeat changed for all of it: the times on screen are one occurrence's, so they are taken back to the series' own day
    const base = current.series_id && scope === 'all' ? ((await cal.get(current.series_id)) ?? current) : current;
    const shifted = current.rrule && scope === 'all' ? { ...body, ...toMasterTimes(body, base.start, date, tz) } : body;
    const patch: PatchEventRequest = { ...body };
    if (shifted.start !== undefined || shifted.end !== undefined || shifted.all_day !== undefined) {
      const times = houseTimes(shifted.all_day ?? base.all_day, shifted.start ?? base.start, shifted.end ?? base.end, tz);
      if ('error' in times) return c.json({ error: 'invalid_times', message: times.error }, 400);
      Object.assign(patch, times);
    }
    try {
      const updated = await cal.update(id, patch, scope, date);
      if (!updated) return c.json({ error: 'not_found' }, 404);
      return c.json(view(updated, c.var.household));
    } catch (err) {
      if (err instanceof MissingDayError) return needsDay(c);
      throw err;
    }
  },
);

calendarRoutes.delete(
  '/events/:id',
  zValidator('param', eventParam, badRequest),
  zValidator('query', scopeQuery, badRequest),
  async (c) => {
    const { id } = c.req.valid('param');
    const { scope, date } = c.req.valid('query');
    if (!eventRef(c.var.household, id)) return badEventId(c);
    const cal = c.var.providers.calendar;
    const current = await cal.get(id);
    if (!current) return c.json({ error: 'not_found' }, 404);
    if (current.read_only) return readOnly(c);
    if (current.kind === 'meal') return mealEvent(c);
    if (current.rrule && current.source !== 'builtin' && scope !== 'all') return notSupported(c);
    try {
      if (!(await cal.remove(id, scope, date))) return c.json({ error: 'not_found' }, 404);
    } catch (err) {
      if (err instanceof MissingDayError) return needsDay(c);
      throw err;
    }
    return c.body(null, 204);
  },
);

calendarRoutes.route('/subscriptions', subscriptionRoutes);
