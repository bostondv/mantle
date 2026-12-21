import type { CalendarEvent, CalendarEventView, HouseholdConfig } from '@fd/shared';
import { memberById } from '../household.ts';

/**
 * Event with its member ids resolved to colours (same shape as GET /api/calendar/events). A Google event leaves out a member
 * without a calendar: it stays in member_ids as stored, but the screens never show them. The built-in calendar and the ICS
 * subscriptions have no such rule (their members need no calendar), so every member shows there. An event with nobody else
 * on it is the whole family's.
 */
export function view(ev: CalendarEvent, h: HouseholdConfig): CalendarEventView {
  const anyMember = ev.source === 'builtin' || ev.source === 'ics';
  const members = ev.member_ids.flatMap((id) => {
    const m = memberById(h, id);
    return m && (anyMember || m.calendar) ? [{ id: m.id, name: m.name, color: m.color }] : [];
  });
  return { ...ev, members };
}
