import { RRule } from 'rrule';
import { addDays, dayOf, startOfDay, toIsoWithOffset, zonedToInstant } from '../lib/time.ts';

/**
 * Recurrence in household wall-clock time, shared by the mock, the built-in calendar and ICS feeds. A series is expanded
 * as its rule's wall-clock times (the first occurrence's day and time, as if UTC), each turned into an instant in the
 * household zone, so a 09:00 repeat stays at 09:00 across both DST changes.
 */

/** The occurrences one series yields per read: a guard against rules that repeat many times a day. */
export const MAX_OCCURRENCES = 1000;

/** A series as stored: its first occurrence, the rule and the days taken out of it. */
export interface Series {
  /** timed: ISO with offset; all-day: 'YYYY-MM-DD' */
  start: string;
  /** timed: ISO with offset; all-day: 'YYYY-MM-DD', exclusive */
  end: string;
  all_day: boolean;
  /** the RRULE body, without the 'RRULE:' prefix */
  rrule: string;
  /** days ('YYYY-MM-DD', house zone) of occurrences taken out of the series */
  exdates: string[];
}

export interface Occurrence {
  /** the day the occurrence starts on, in the house zone: its id is `<series>@<day>` */
  day: string;
  start: string;
  end: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** The date of a wall-clock value (a Date built with Date.UTC of wall-clock fields). */
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const body = (rrule: string) => rrule.replace(/^RRULE:/, '');
/** rrule's options string, without its 'RRULE:' prefix. */
const strip = (s: string) => s.replace(/^RRULE:/, '');

/** The first and last instants of an event (all-day: its day boundaries, end exclusive). */
export function boundsOf(s: { start: string; end: string; all_day: boolean }, tz: string): [number, number] {
  return s.all_day ? [startOfDay(s.start, tz), startOfDay(s.end, tz)] : [Date.parse(s.start), Date.parse(s.end)];
}

/** The rule of a series, anchored at its first occurrence's wall clock. */
function ruleOf(s: Series): RRule {
  const day = s.start.slice(0, 10);
  const [h, m] = s.all_day ? [0, 0] : (s.start.slice(11, 16).split(':').map(Number) as [number, number]);
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  return new RRule({ ...RRule.parseString(body(s.rrule)), dtstart: new Date(Date.UTC(y, mo - 1, d, h, m)) });
}

/**
 * The occurrences of a series that overlap [lo, hi) (instants in the household zone), exdates left out. Each occurrence
 * is the rule's wall-clock time turned into an instant; at most MAX_OCCURRENCES are produced per call.
 */
export function occurrencesOf(s: Series, lo: number, hi: number, tz: string): Occurrence[] {
  const [b, e] = boundsOf(s, tz);
  const duration = e - b;
  const wallLo = new Date(lo - 36 * 3600_000 - (s.all_day ? 0 : duration));
  const wallHi = new Date(hi + 36 * 3600_000);
  const excluded = new Set(s.exdates);
  let seen = 0;
  const out: Occurrence[] = [];
  for (const occ of ruleOf(s).between(wallLo, wallHi, true, () => ++seen <= MAX_OCCURRENCES)) {
    const day = ymd(occ);
    if (excluded.has(day)) continue;
    const os = s.all_day ? startOfDay(day, tz) : zonedToInstant(day, occ.getUTCHours(), occ.getUTCMinutes(), tz);
    if (!(os < hi && os + Math.max(duration, 1) > lo)) continue;
    out.push(
      s.all_day
        ? { day, start: day, end: addDays(day, Math.round(duration / 86_400_000)) }
        : { day, start: toIsoWithOffset(os, tz), end: toIsoWithOffset(os + duration, tz) },
    );
  }
  return out;
}

/** How many occurrences of the rule start before `day` (exdates aside): the COUNT that a series cut at `day` keeps. */
function countBefore(s: Series, day: string): number {
  let n = 0;
  ruleOf(s).all((d) => {
    if (ymd(d) >= day) return false;
    n++;
    return true;
  });
  return n;
}

/** 23:59:59 on the day before `day`, as a wall-clock Date (the rule's UNTIL domain). */
function endOfDayBefore(day: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1, 23, 59, 59));
}

/**
 * The rule for the occurrences of `s` before `day`, for the series a "this and following" edit leaves behind: COUNT becomes
 * the occurrences before `day`, and an UNTIL ends the day before. `day` must be a later occurrence than the first.
 */
export function ruleBefore(s: Series, day: string): string {
  const opts = RRule.parseString(body(s.rrule));
  if (opts.count != null) {
    const kept = countBefore(s, day);
    if (kept < 1) throw new Error('ruleBefore: the first occurrence has nothing before it');
    return strip(RRule.optionsToString({ ...opts, count: kept }));
  }
  const cut = endOfDayBefore(day);
  const until = opts.until && opts.until < cut ? opts.until : cut;
  return strip(RRule.optionsToString({ ...opts, until }));
}

/**
 * The rule for the occurrences of `s` from `day` on, for the series a "this and following" edit makes: COUNT is what is
 * left of it, UNTIL and the interval stay. Throws when nothing is left (`day` must be an occurrence).
 */
export function ruleFrom(s: Series, day: string): string {
  const opts = RRule.parseString(body(s.rrule));
  if (opts.count != null) {
    const left = opts.count - countBefore(s, day);
    if (left < 1) throw new Error('ruleFrom: no occurrences left');
    return strip(RRule.optionsToString({ ...opts, count: left }));
  }
  return strip(RRule.optionsToString(opts));
}

/** Days between two 'YYYY-MM-DD' days (b - a). */
export const dayDiff = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
