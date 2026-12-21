// Birthdays: each member's birthday, shown on the calendar and on Today. Nothing is stored or sent to Google: the
// events are built from the household on every read. Pure (no I/O); days are 'YYYY-MM-DD' (see lib/time.ts).
import type { CalendarEventView, HouseholdConfig, Member, TodayBirthday } from '@fd/shared';
import { addDays } from '../lib/time.ts';

/** The calendar id of birthday events: they belong to no Google calendar and are never written. */
export const BIRTHDAY_CALENDAR = 'birthdays';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

const yearOf = (day: string): number => Number(day.slice(0, 4));

export const isLeapYear = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** A real 'YYYY-MM-DD' from 1900 on (2025-02-30 is not one). Only the form: callers check it is not in the future. */
export function isBirthdayText(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = DAY.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** The day a birthday falls on in `year`. Feb 29 falls on Feb 28 in a non-leap year. */
export function birthdayIn(birthday: string, year: number): string {
  const md = birthday.slice(5) === '02-29' && !isLeapYear(year) ? '02-28' : birthday.slice(5);
  return `${String(year).padStart(4, '0')}-${md}`;
}

/** Whole days from `a` to `b` (both 'YYYY-MM-DD'). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
}

/**
 * The next birthday on or after `today`: its day, the age turned on it and the days until it (0 = today). Null when the
 * birth is later than that. The birth year itself is not a birthday (no age 0), so a newborn's first is at one.
 */
export function nextBirthday(birthday: string, today: string): { date: string; age: number; days_until: number } | null {
  const born = yearOf(birthday);
  for (let year = yearOf(today); year <= yearOf(today) + 1; year++) {
    const date = birthdayIn(birthday, year);
    if (year > born && date >= today) return { date, age: year - born, days_until: daysBetween(today, date) };
  }
  return null;
}

/** Every birthday from `from` to `to` (both inclusive), in date order. */
export function birthdayOccurrences(birthday: string, from: string, to: string): { date: string; age: number }[] {
  const born = yearOf(birthday);
  const out: { date: string; age: number }[] = [];
  for (let year = Math.max(yearOf(from), born + 1); year <= yearOf(to); year++) {
    const date = birthdayIn(birthday, year);
    if (date >= from && date <= to) out.push({ date, age: year - born });
  }
  return out;
}

/**
 * Birthday events from `from` to `to` (both inclusive), all-day, in date order. Each carries its member in `members`
 * whether or not the member has a calendar (view() would leave them out). Ids are `birthday:<memberId>:<year>`: they hold
 * no '.', so the event routes reject them as unknown ids (calendar/ids.ts) instead of looking them up.
 */
export function birthdayEvents(h: HouseholdConfig, from: string, to: string): CalendarEventView[] {
  const out: CalendarEventView[] = [];
  for (const m of h.members) {
    if (!m.birthday) continue;
    for (const { date, age } of birthdayOccurrences(m.birthday, from, to)) out.push(birthdayEvent(m, date, age));
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

function birthdayEvent(m: Member, date: string, age: number): CalendarEventView {
  return {
    id: `birthday:${m.id}:${yearOf(date)}`,
    calendar_id: BIRTHDAY_CALENDAR,
    title: `${m.name}'s birthday`,
    start: date,
    end: addDays(date, 1),
    all_day: true,
    member_ids: [m.id],
    kind: 'birthday',
    age,
    members: [{ id: m.id, name: m.name, color: m.color }],
  };
}

/** Today's birthdays: the members whose next birthday is within `days` of `today` (0 = today), soonest first, ties in household order. */
export function upcomingBirthdays(h: HouseholdConfig, today: string, days: number): TodayBirthday[] {
  const out: TodayBirthday[] = [];
  for (const m of h.members) {
    if (!m.birthday) continue;
    const next = nextBirthday(m.birthday, today);
    if (next && next.days_until <= days) {
      out.push({ member_id: m.id, name: m.name, color: m.color, date: next.date, days_until: next.days_until, age: next.age });
    }
  }
  return out.sort((a, b) => a.days_until - b.days_until);
}
