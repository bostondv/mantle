import type { CalendarEvent, TimedMeal } from '@fd/shared';
import { encodeEventId } from './ids.ts';

/** An event as a provider read it: its raw ids, within `calendarId`. Ids go to the client only through publish. */
export interface Sourced {
  calendarId: string;
  /** iCalUID: the same event in several calendars shares it (null for the mock) */
  ical: string | null;
  event: CalendarEvent;
}

/** The client form of a sourced event: ids encoded with their calendar, and the members given (or as read). */
export function publish(s: Sourced, memberIds: string[] = s.event.member_ids): CalendarEvent {
  const { series_id, ...rest } = s.event;
  return {
    ...rest,
    id: encodeEventId(s.calendarId, s.event.id),
    member_ids: memberIds,
    ...(series_id ? { series_id: encodeEventId(s.calendarId, series_id) } : {}),
  };
}

/**
 * One entry per event across every calendar read. Copies of an event in several calendars (same iCalUID and start)
 * are shown once: the family-calendar copy when there is one, else the first. Its members are the union of the copies'.
 */
export function mergeSourced(items: Sourced[], family: string): CalendarEvent[] {
  const groups = new Map<string, Sourced[]>();
  for (const s of items) {
    const key = s.ical ? `${s.ical}|${s.event.start}` : `${s.calendarId}|${s.event.id}`;
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  const out: CalendarEvent[] = [];
  for (const copies of groups.values()) {
    const canonical = copies.find((s) => s.calendarId === family) ?? copies[0]!;
    const members = [...new Set([canonical, ...copies].flatMap((s) => s.event.member_ids))];
    out.push(publish(canonical, members));
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** What a meal event (marked '<date>:<meal>' by meals/calendar-sync.ts) adds to the event: its kind, colour and slot. */
export function mealFields(key: string, color: string | null | undefined) {
  const [date, meal] = key.split(':') as [string, TimedMeal];
  return { kind: 'meal' as const, color: color ?? undefined, meal_slot: { date, meal } };
}
