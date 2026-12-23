import { mealFields } from './model.ts';
import type { CalendarEvent } from '@fd/shared';
import { eventMaster } from './ids.ts';
import { boundsOf, occurrencesOf, type Series } from './recur.ts';
import { addDays, dayOf, isDay, startOfDay } from '../lib/time.ts';

/**
 * The stored shape of an event in a series-capable store (the built-in calendar's rows, and an ICS feed's cached rows):
 * a single event, a series master (rrule set, the first occurrence as its start), or an override (series_id and
 * original_date name the occurrence it replaces; its own start and end are where it now is). Calendar ids are raw here;
 * publish() encodes them for the client.
 */
export interface SeriesRow {
  id: string;
  calendar_id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  member_ids: string[];
  location: string | null;
  notes: string | null;
  rrule: string | null;
  /** a master: the days ('YYYY-MM-DD') of occurrences taken out of the series */
  exdates: string[];
  /** an override: the master it belongs to */
  series_id: string | null;
  /** an override: the day of the occurrence it replaces */
  original_date: string | null;
  created_by: string | null;
  color_id: string | null;
  meal_key: string | null;
}

/** A row as the event it is (raw ids). A meal (meal_key set) is the family's and carries its colour, as in Google. */
export function eventOf(r: SeriesRow): CalendarEvent {
  return {
    id: r.id,
    calendar_id: r.calendar_id,
    title: r.title,
    start: r.start,
    end: r.end,
    all_day: r.all_day,
    member_ids: r.member_ids,
    location: r.location,
    notes: r.notes,
    rrule: r.rrule,
    created_by: r.created_by,
    ...(r.meal_key ? mealFields(r.meal_key, r.color_id) : {}),
  };
}

/** An override as the occurrence it replaces: id `<series>@<original day>`, and the series' rule (occurrences carry it too). */
function overrideEvent(master: SeriesRow, ov: SeriesRow): CalendarEvent {
  return { ...eventOf(ov), id: `${master.id}@${ov.original_date ?? ''}`, series_id: master.id, rrule: master.rrule };
}

const overlaps = (r: SeriesRow, lo: number, hi: number, tz: string): boolean => {
  const [b, e] = boundsOf(r, tz);
  return b < hi && Math.max(e, b + 1) > lo;
};

/** The day an event starts on, in the household zone. */
export const firstDayOf = (r: { start: string; all_day: boolean }, tz: string): string =>
  r.all_day ? r.start : dayOf(Date.parse(r.start), tz);

/** The rule side of a series row, for the occurrence expansion (overrides' days are added by the caller). */
export const seriesOf = (r: SeriesRow, extraExdates: string[] = []): Series => ({
  start: r.start,
  end: r.end,
  all_day: r.all_day,
  rrule: r.rrule ?? '',
  exdates: [...r.exdates, ...extraExdates],
});

/**
 * The events of a calendar's rows that overlap [lo, hi) (instants, house zone): singles as stored, each series' occurrences
 * (id `<series>@<day>`, its excluded days and its overrides left out) and each override by its own times. An override whose
 * series is missing is shown as itself.
 */
export function expandSeries(rows: SeriesRow[], lo: number, hi: number, tz: string): CalendarEvent[] {
  const masters = new Map<string, SeriesRow>();
  for (const r of rows) if (r.rrule && !r.series_id) masters.set(r.id, r);
  const overridesOf = new Map<string, SeriesRow[]>();
  for (const r of rows) {
    if (!r.series_id || !r.original_date || !masters.has(r.series_id)) continue;
    overridesOf.set(r.series_id, [...(overridesOf.get(r.series_id) ?? []), r]);
  }
  const out: CalendarEvent[] = [];
  for (const r of rows) {
    if (r.series_id) {
      const master = masters.get(r.series_id);
      if (master) {
        if (r.original_date && overlaps(r, lo, hi, tz)) out.push(overrideEvent(master, r));
      } else if (overlaps(r, lo, hi, tz)) out.push(eventOf(r));
      continue;
    }
    if (r.rrule) {
      const overridden = (overridesOf.get(r.id) ?? []).flatMap((o) => (o.original_date ? [o.original_date] : []));
      for (const occ of occurrencesOf(seriesOf(r, overridden), lo, hi, tz)) {
        out.push({ ...eventOf(r), id: `${r.id}@${occ.day}`, series_id: r.id, start: occ.start, end: occ.end });
      }
      continue;
    }
    if (overlaps(r, lo, hi, tz)) out.push(eventOf(r));
  }
  return out;
}

/**
 * The event one raw id names among a calendar's rows: a single event or a series as stored (no day), or one occurrence
 * (`<series>@<day>`): its override when it has one, else the rule's occurrence that day. Null when there is none. An
 * override's own id is not addressable: its occurrence id is.
 */
export function resolveEvent(rows: SeriesRow[], eventId: string, tz: string): CalendarEvent | null {
  const master = rows.find((r) => r.id === eventMaster(eventId) && !r.series_id);
  if (!master) return null;
  const at = eventId.indexOf('@');
  const day = at === -1 ? null : eventId.slice(at + 1);
  if (day === null || !master.rrule) return eventOf(master);
  if (!isDay(day)) return null;
  const ov = rows.find((r) => r.series_id === master.id && r.original_date === day);
  if (ov) return overrideEvent(master, ov);
  const found = expandSeries([master], startOfDay(day, tz), startOfDay(addDays(day, 1), tz), tz);
  return found.find((e) => e.id === `${master.id}@${day}`) ?? null;
}
