// Shared calendar helpers: day maths on 'YYYY-MM-DD' strings, household-zone times, event bucketing, the cached range query and invalidation.
import { signal } from '@preact/signals';
import type { CalendarEventsResponse, CalendarEventView, CalendarWarning, DueTask, DueTasksResponse, HouseholdResponse, Member } from '@fd/shared';
import { personStyle } from '@fd/ui';
import { refresh, peek, useQuery } from '../../data.ts';
import { now, timezone, today } from '../../clock.ts';
import { current } from '../../router.ts';
import { colorHex } from './colors.ts';

export type View = 'day' | 'week' | 'month' | 'schedule';
export type Ev = CalendarEventView;

const pad = (n: number) => String(n).padStart(2, '0');
const parse = (day: string): [number, number, number] => day.split('-').map(Number) as [number, number, number];
const utc = (day: string) => Date.UTC(...(([y, m, d]) => [y, m - 1, d] as [number, number, number])(parse(day)));
const fromUtc = (ms: number) => {
  const t = new Date(ms);
  return `${String(t.getUTCFullYear()).padStart(4, '0')}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};

export const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUtc(utc(s)) === s;
export const addDays = (day: string, n: number) => fromUtc(utc(day) + n * 86_400_000);
export const daysBetween = (a: string, b: string) => Math.round((utc(b) - utc(a)) / 86_400_000);
/** Monday of the week containing `day`. */
export const weekStart = (day: string) => addDays(day, -((new Date(utc(day)).getUTCDay() + 6) % 7));
export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
export const daysInMonth = (day: string) => {
  const [y, m] = parse(day);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
/** Same day-of-month `n` months away, clamped to the month's length. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = parse(day);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const first_ = fromUtc(first.getTime());
  return `${first_.slice(0, 8)}${pad(Math.min(d, daysInMonth(first_)))}`;
}
/** The day `n` views away: a day, a week or a month. */
export const shiftAnchor = (view: View, day: string, n: number) => (view === 'month' ? addMonths(day, n) : addDays(day, view === 'week' ? 7 * n : n));
export const dayNum = (day: string) => Number(day.slice(8));
const fmt = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...o }).format(utc(day));
export const weekdayShort = (day: string) => fmt(day, { weekday: 'short' });
export const monthLong = (day: string) => fmt(day, { month: 'long', year: 'numeric' });
export const longDay = (day: string) => fmt(day, { weekday: 'long', month: 'long', day: 'numeric' });
export const mediumDay = (day: string) => fmt(day, { weekday: 'short', month: 'short', day: 'numeric' });

/** "Oct 12 – 18" or "Oct 28 – Nov 3". */
export function weekRange(start: string): string {
  const end = addDays(start, 6);
  const a = fmt(start, { month: 'short', day: 'numeric' });
  return start.slice(5, 7) === end.slice(5, 7) ? `${a} – ${dayNum(end)}` : `${a} – ${fmt(end, { month: 'short', day: 'numeric' })}`;
}

/** The `?date=` of the current URL, else today. */
export function dateParam(): string {
  const d = current.value.query.get('date');
  return isDay(d) ? d : today();
}

/** Link to a calendar view on a day; today is the default so it needs no query. */
export const calHref = (view: View, day: string) => `/calendar/${view}${day === today() ? '' : `?date=${day}`}`;

/** '15:45' -> '3:45 PM' */
export function timeLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${h % 12 || 12}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`;
}
export const startHHMM = (e: Ev) => e.start.slice(11, 16);
export const endHHMM = (e: Ev) => e.end.slice(11, 16);
export const startDay = (e: Ev) => e.start.slice(0, 10);
/** Fractional hour of 'HH:MM'. */
export const hourOf = (hhmm: string) => Number(hhmm.slice(0, 2)) + Number(hhmm.slice(3, 5)) / 60;
/** Fractional hour a timed event starts on `day` (0 when it began on an earlier day). */
export const startHour = (e: Ev, day: string) => (startDay(e) < day ? 0 : hourOf(startHHMM(e)));
/** Fractional hour a timed event ends on `day` (24 when it runs past midnight). */
export const endHour = (e: Ev, day: string) => (e.end.slice(0, 10) > day ? 24 : hourOf(endHHMM(e)));

/** Fractional hour of the app's "now" in the household zone. */
export function nowHour(ts: number = now()): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' }).formatToParts(ts);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get('hour') + get('minute') / 60;
}

/** Offset of the household zone from UTC at instant `ts`, in ms (Toronto in October: -4 h). */
function offsetMs(ts: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ts / 1000) * 1000;
}

/** A household wall-clock time ('2026-10-14', '17:00') as ISO 8601 with its offset, which is what the API takes. */
export function zonedIso(day: string, hhmm: string, tz: string = timezone.value): string {
  const [y, m, d] = parse(day);
  const [h, mi] = hhmm.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const first = wall - offsetMs(wall, tz);
  const ts = wall - offsetMs(first, tz); // a second pass settles the offset across a DST change
  const off = offsetMs(ts, tz);
  const mins = Math.abs(off) / 60_000;
  return `${day}T${hhmm}:00${off < 0 ? '-' : '+'}${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
}

/** Shown colour and label for an event with no members: the whole family. */
export const FAMILY = { id: 'family', name: 'Family', color: '#6E52D9' };
/** A planned meal takes its Google colour; other events, their first member's colour (the family's when none). */
export const personColor = (e: Ev) => (e.kind === 'meal' ? colorHex(e.color) : undefined) ?? e.members[0]?.color ?? FAMILY.color;
export const eventStyle = (e: Ev) => personStyle(personColor(e));
export const whoLabel = (e: Ev) => (e.members.length ? e.members.map((m) => m.name).join(', ') : 'Everyone');
/** A birthday (kind 'birthday') is built from a member's birthday: read-only, all day, its one member is the person. */
export const isBirthday = (e: Ev) => e.kind === 'birthday';
export const birthdayName = (e: Ev) => e.members[0]?.name ?? e.title;

/**
 * Last day an event covers: all-day ends are exclusive; a timed event runs to the day it ends on (one that ends at
 * exactly midnight stops the day before). Never before the start day.
 */
export function lastDay(e: Ev): string {
  const first = startDay(e);
  const last = e.all_day ? addDays(e.end, -1) : e.end.slice(11, 16) === '00:00' ? addDays(e.end.slice(0, 10), -1) : e.end.slice(0, 10);
  return last < first ? first : last;
}
/** Does the event cover more than one day? */
export const isMultiDay = (e: Ev) => lastDay(e) > startDay(e);
/** "Day 2/3" for an event that covers several days, as seen on `day`; null for a one-day event. */
export function dayOfLabel(e: Ev, day: string): string | null {
  if (!isMultiDay(e)) return null;
  return `Day ${daysBetween(startDay(e), day) + 1}/${daysBetween(startDay(e), lastDay(e)) + 1}`;
}

/** One event's stretch across a week row: columns 0..6, its lane (row of bars), and whether it continues past either edge. */
export interface Segment {
  e: Ev;
  col: number;
  span: number;
  lane: number;
  fromPrev: boolean;
  toNext: boolean;
}
/**
 * Lays events out over seven days as bars: an event covering several days is one bar split at the week edges. Longer
 * and all-day bars take the first lanes so a multi-day event keeps the same lane across its days; the rest follow in
 * start order. A lane is the first one free over all the bar's columns.
 */
export function weekSegments(events: Ev[], days: string[]): Segment[] {
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const segs: Segment[] = [];
  for (const e of events) {
    const s = startDay(e);
    const l = lastDay(e);
    if (s > last || l < first) continue;
    const a = s < first ? first : s;
    const b = l > last ? last : l;
    segs.push({ e, col: daysBetween(first, a), span: daysBetween(a, b) + 1, lane: 0, fromPrev: s < first, toNext: l > last });
  }
  const rank = (g: Segment) => (isTaskEv(g.e) ? 2 : g.e.all_day || isMultiDay(g.e) ? 0 : 1);
  segs.sort((x, y) => rank(x) - rank(y) || y.span - x.span || x.col - y.col || x.e.start.localeCompare(y.e.start) || x.e.id.localeCompare(y.e.id));
  const busy: boolean[][] = [];
  for (const g of segs) {
    let lane = 0;
    while ((busy[lane] ??= Array<boolean>(days.length).fill(false)).slice(g.col, g.col + g.span).some(Boolean)) lane++;
    busy[lane]!.fill(true, g.col, g.col + g.span);
    g.lane = lane;
  }
  return segs;
}

export interface DayEvents {
  allDay: Ev[];
  timed: Ev[];
}
/** Buckets events into the given days. */
export function bucket(events: Ev[], days: string[]): Map<string, DayEvents> {
  const map = new Map<string, DayEvents>(days.map((d) => [d, { allDay: [], timed: [] }]));
  for (const e of events) {
    const first = startDay(e);
    const last = lastDay(e);
    for (let d = first < days[0]! ? days[0]! : first; d <= last && d <= days[days.length - 1]!; d = addDays(d, 1)) {
      map.get(d)?.[e.all_day ? 'allDay' : 'timed'].push(e);
    }
  }
  for (const b of map.values()) b.timed.sort((x, y) => x.start.localeCompare(y.start));
  return map;
}

/** Is the event over, at the app's "now"? */
export function isPast(e: Ev, nowMs: number): boolean {
  return !e.all_day && Date.parse(e.end) <= nowMs;
}

/** The day an expanded occurrence falls on (its id ends '@2026-10-14'), else undefined for a series master. */
export const occurrenceDay = (id: string): string | undefined => {
  const at = id.indexOf('@');
  return at < 0 ? undefined : id.slice(at + 1);
};

// ---- who is shown
const HIDDEN_KEY = 'fd.calendar.hidden';

/** Ids of the people (or Family) whose events are hidden. Kept per device; nothing is hidden to start with. */
function readHidden(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
const hidden = signal<string[]>(readHidden());

/** The hidden ids, read during render so the screen follows a toggle. */
export const hiddenPeople = (): string[] => hidden.value;

function setHidden(next: string[]): void {
  hidden.value = next;
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
  } catch {
    // no storage (a private window, blocked site data): the choice lasts this visit
  }
}

/** Shows or hides one person (or Family). Remembered on this device when storage allows. */
export const togglePerson = (id: string): void => setHidden(hidden.value.includes(id) ? hidden.value.filter((x) => x !== id) : [...hidden.value, id]);

/** Shows everyone again. */
export const clearHidden = (): void => setHidden([]);

/** The members the calendar shows a column or chip for: those with a calendar of their own. */
export const calendarPeople = (members: Member[] | undefined): Member[] => (members ?? []).filter((m) => m.calendar);

/**
 * Is an event shown under the person filter? An event on a shown person is shown. One with nobody who has a calendar
 * on it (the whole family, or only someone without a calendar) is shown under Family.
 */
export function isShown(e: Ev, people: Member[], off: string[]): boolean {
  const on = e.members.filter((m) => people.some((p) => p.id === m.id));
  return on.length === 0 ? !off.includes(FAMILY.id) : on.some((m) => !off.includes(m.id));
}

// ---- dated to-dos (GET /api/lists/due), merged into the views on the client: the event model stays the Worker's calendar's
/** A to-do as a one-day all-day entry, so the month's bar layout can place it; `isTaskEv` tells it apart. */
export const taskAsEv = (t: DueTask): Ev => ({
  id: `task:${t.id}`, calendar_id: t.list_id, title: t.title, start: t.due!, end: addDays(t.due!, 1), all_day: true, member_ids: [], members: [],
});
export const isTaskEv = (e: Ev) => e.id.startsWith('task:');
/** Open to-dos first, then ticked ones; each in the Worker's order (list, then item). */
export const byDueDay = (tasks: DueTask[], days: string[]): Map<string, DueTask[]> => {
  const map = new Map<string, DueTask[]>(days.map((d) => [d, []]));
  for (const t of tasks) map.get(t.due!)?.push(t);
  for (const l of map.values()) l.sort((a, b) => Number(a.completed) - Number(b.completed));
  return map;
};
export const openSheetForTask = (t: DueTask): { listId: string; itemId: string } => ({ listId: t.list_id, itemId: t.id });

const dueKeys = new Set<string>();
/**
 * Dated to-dos for an inclusive day range. `ready` is true once they are in or could not be loaded (the views then show
 * the calendar without them rather than waiting); the views wait for it so the to-dos never push the layout down later.
 */
export function useDueTasks(from: string, to: string): { tasks: DueTask[]; ready: boolean } {
  const key = `/api/lists/due?from=${from}&to=${to}`;
  dueKeys.add(key);
  const q = useQuery<DueTasksResponse>(key);
  return { tasks: q.data.value?.items ?? [], ready: q.data.value !== undefined || q.error.value !== undefined };
}

// ---- data
const keys = new Set<string>();
const rangeKey = (from: string, to: string) => `/api/calendar/events?from=${from}&to=${to}`;

/** Events for an inclusive day range, polled like any query. Remembered so writes can refresh every range seen. */
export function useEvents(from: string, to: string) {
  const key = rangeKey(from, to);
  keys.add(key);
  const q = useQuery<CalendarEventsResponse>(key);
  return q;
}

/** An event from any range already on screen, or undefined. */
export function findCached(id: string): Ev | undefined {
  for (const key of keys) {
    const hit = peek<CalendarEventsResponse>(key)?.events.find((e) => e.id === id);
    if (hit) return hit;
  }
  return undefined;
}

// ---- member calendars that did not load (the Worker leaves their events out). Dismissed for this visit.
const dismissedWarnings = signal<string | null>(null);
const warningKey = (w: CalendarWarning[]) => w.map((x) => (x.family ? 'family' : x.calendar_member)).join(',');

/** The warnings to show: none once dismissed, until a different set of calendars fails. */
export function visibleWarnings(w: CalendarWarning[] | undefined): CalendarWarning[] {
  return w && w.length > 0 && dismissedWarnings.value !== warningKey(w) ? w : [];
}

export function dismissWarnings(w: CalendarWarning[]): void {
  dismissedWarnings.value = warningKey(w);
}

export const useMembers = (): Member[] | undefined => useQuery<HouseholdResponse>('/api/household', { poll: false }).data.value?.members;

/** Refreshes every calendar range seen so far plus the Today screen. */
export function invalidateCalendar(): Promise<unknown> {
  return Promise.all([...keys, ...dueKeys, '/api/today'].map(refresh));
}
