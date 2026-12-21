import { RRule } from 'rrule';
import type { ChoreDaySummary, ChoreOccurrence, ChoreProgress, Daypart } from '@fd/shared';
import { addDays, dayOf, wallTime, zonedToInstant } from '../lib/time.ts';

/**
 * Occurrence expansion for chores and routines (pure; no DB, no clock). Occurrences are computed, never stored.
 *
 * Repeats expand in the household's wall-clock days: the rule runs with a "floating" DTSTART (the date at 00:00 UTC),
 * so every result is a calendar date and DST never shifts or doubles a day. Times of day are applied afterwards with
 * the zone (`due_at`).
 */

export interface ChoreDef {
  id: string;
  title: string;
  emoji: string | null;
  type: 'chore' | 'routine';
  up_for_grabs: boolean;
  rrule: string | null;
  start_date: string;
  until_date: string | null;
  time: string | null;
  daypart: Daypart | null;
  stars: number;
  notes: string | null;
  profile_ids: string[];
}
export interface ExceptionRow { chore_id: string; date: string; kind: 'skip' | 'moved'; moved_to: string | null }
export interface CompletionRow {
  id: number;
  chore_id: string;
  profile_id: string | null;
  date: string;
  completed_by: string | null;
  completed_at: number;
  stars_awarded: number;
}

/** How far back a missed chore can still carry over to today. */
export const LATE_LOOKBACK_DAYS = 90;
export const DAYPARTS: Daypart[] = ['morning', 'afternoon', 'evening'];
const dayMs = (day: string) => {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, mo - 1, d);
};
export const daysBetween = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / 86_400_000);

/** Part of the day for a wall-clock hour: morning before 12:00, afternoon before 17:00, then evening. */
export function daypartAt(now: number, tz: string): Daypart {
  const h = wallTime(now, tz).h;
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}

const ALLOWED_FREQ = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

/** Parses an RRULE string (with or without the "RRULE:" prefix) anchored at `start`. Throws on a bad or unsupported rule. */
export function parseRule(rrule: string, start: string): RRule {
  const text = rrule.trim().replace(/^RRULE:/i, '');
  const freq = /(?:^|;)FREQ=([A-Z]+)/i.exec(text)?.[1]?.toUpperCase();
  if (!freq || !ALLOWED_FREQ.has(freq)) throw new Error('unsupported_rrule');
  const opts = RRule.parseString(text);
  delete opts.until; // the series end is the `until_date` column
  return new RRule({ ...opts, dtstart: new Date(dayMs(start)) });
}

/** Scheduled days of one chore within [from, to] (inclusive): rule or one-off, series bounds, skips and moves applied. */
export function scheduledDates(chore: ChoreDef, exceptions: ExceptionRow[], from: string, to: string): string[] {
  const lo = from > chore.start_date ? from : chore.start_date;
  const hi = chore.until_date && chore.until_date < to ? chore.until_date : to;
  const days = new Set<string>();
  if (lo <= hi) {
    if (!chore.rrule) {
      if (chore.start_date >= lo && chore.start_date <= hi) days.add(chore.start_date);
    } else {
      const rule = parseRule(chore.rrule, chore.start_date);
      for (const d of rule.between(new Date(dayMs(lo)), new Date(dayMs(hi)), true)) days.add(d.toISOString().slice(0, 10));
    }
  }
  for (const ex of exceptions) {
    if (ex.chore_id !== chore.id) continue;
    days.delete(ex.date);
  }
  for (const ex of exceptions) {
    if (ex.chore_id === chore.id && ex.kind === 'moved' && ex.moved_to && ex.moved_to >= from && ex.moved_to <= to) days.add(ex.moved_to);
  }
  return [...days].sort();
}

export interface DayInput {
  chores: ChoreDef[];
  exceptions: ExceptionRow[];
  /** completions covering the window that is expanded (extra rows are fine) */
  completions: CompletionRow[];
  tz: string;
}

function completionIndex(rows: CompletionRow[]) {
  const m = new Map<string, CompletionRow>();
  for (const r of rows) m.set(`${r.chore_id}|${r.profile_id ?? '*'}|${r.date}`, r);
  const byChoreDate = new Map<string, CompletionRow>();
  for (const r of rows) if (!byChoreDate.has(`${r.chore_id}|${r.date}`)) byChoreDate.set(`${r.chore_id}|${r.date}`, r);
  return {
    /** the row ticking this copy: per profile, or any row at all for an up-for-grabs chore */
    find(chore: ChoreDef, unit: string | null, date: string): CompletionRow | undefined {
      return chore.up_for_grabs ? byChoreDate.get(`${chore.id}|${date}`) : m.get(`${chore.id}|${unit}|${date}`);
    },
  };
}

function occurrence(chore: ChoreDef, unit: string | null, date: string, comp: CompletionRow | undefined, lateDays: number, tz: string): ChoreOccurrence {
  const [hh, mm] = chore.time ? (chore.time.split(':').map(Number) as [number, number]) : [0, 0];
  return {
    chore_id: chore.id,
    title: chore.title,
    emoji: chore.emoji,
    type: chore.type,
    profile_id: unit ?? comp?.profile_id ?? null,
    date,
    time: chore.time,
    due_at: chore.time ? zonedToInstant(date, hh, mm, tz) : null,
    daypart: chore.daypart,
    stars: chore.stars,
    up_for_grabs: chore.up_for_grabs,
    done: !!comp,
    completed_by: comp?.completed_by ?? null,
    completed_at: comp?.completed_at ?? null,
    late_days: lateDays,
    notes: chore.notes,
  };
}

const units = (c: ChoreDef): (string | null)[] => (c.up_for_grabs ? [null] : c.profile_ids);

/**
 * The list for one day. On `today` a missed chore (not a routine) stays until ticked, marked N days late; when the next
 * copy comes due only the newest shows. A late chore ticked today is still listed (done) that day. Other days show only
 * what was scheduled.
 */
export function occurrencesForDay(input: DayInput, date: string, today: string): ChoreOccurrence[] {
  const carry = date === today;
  const from = carry ? addDays(date, -LATE_LOOKBACK_DAYS) : date;
  const idx = completionIndex(input.completions);
  const out: ChoreOccurrence[] = [];
  for (const chore of input.chores) {
    const sched = scheduledDates(chore, input.exceptions, from, date);
    const last = sched[sched.length - 1];
    if (!last) continue;
    for (const unit of units(chore)) {
      if (last === date) {
        out.push(occurrence(chore, unit, date, idx.find(chore, unit, date), 0, input.tz));
      } else if (carry && chore.type === 'chore') {
        const comp = idx.find(chore, unit, last);
        if (!comp || dayOf(comp.completed_at, input.tz) === date) {
          out.push(occurrence(chore, unit, last, comp, daysBetween(last, date), input.tz));
        }
      }
    }
  }
  return out;
}

/** Everything scheduled within [from, to] (no late carry-over), in date order. */
export function occurrencesForRange(input: DayInput, from: string, to: string): ChoreOccurrence[] {
  const idx = completionIndex(input.completions);
  const out: ChoreOccurrence[] = [];
  for (const chore of input.chores) {
    for (const d of scheduledDates(chore, input.exceptions, from, to)) {
      for (const unit of units(chore)) out.push(occurrence(chore, unit, d, idx.find(chore, unit, d), 0, input.tz));
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export function summarizeDays(occ: ChoreOccurrence[], from: string, to: string): ChoreDaySummary[] {
  const days: ChoreDaySummary[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push({ date: d, done: 0, total: 0 });
  const byDate = new Map(days.map((x) => [x.date, x]));
  for (const o of occ) {
    const s = byDate.get(o.date);
    if (!s) continue;
    s.total++;
    if (o.done) s.done++;
  }
  return days;
}

/** Display order: by member order, routines (by part of day) before chores, late first, untimed before timed. */
export function sortOccurrences(occ: ChoreOccurrence[], memberOrder: string[]): ChoreOccurrence[] {
  const rank = (o: ChoreOccurrence) => {
    const p = o.profile_id ? memberOrder.indexOf(o.profile_id) : -1;
    return p < 0 ? memberOrder.length : p;
  };
  const withIndex = occ.map((o, i) => ({ o, i }));
  withIndex.sort((a, b) => {
    const x = a.o, y = b.o;
    return (
      Number(x.up_for_grabs) - Number(y.up_for_grabs) ||
      rank(x) - rank(y) ||
      Number(x.type === 'chore') - Number(y.type === 'chore') ||
      (x.type === 'routine' ? DAYPARTS.indexOf(x.daypart ?? 'morning') - DAYPARTS.indexOf(y.daypart ?? 'morning') : 0) ||
      y.late_days - x.late_days ||
      (x.time ?? '').localeCompare(y.time ?? '') ||
      a.i - b.i
    );
  });
  return withIndex.map((x) => x.o);
}

/**
 * Per-member progress. `dueDaypart` (the current part of the day, only when the day is today) hides routines of later
 * parts from the headline done/total; `parts` always counts every routine.
 */
export function progressFor(
  memberIds: string[], occ: ChoreOccurrence[], completions: CompletionRow[], date: string, dueDaypart: Daypart | null,
): { progress: Record<string, ChoreProgress>; household: { done: number; total: number } } {
  const progress: Record<string, ChoreProgress> = {};
  for (const id of memberIds) progress[id] = { done: 0, total: 0, parts: {}, stars_today: 0 };
  const household = { done: 0, total: 0 };
  const limit = dueDaypart ? DAYPARTS.indexOf(dueDaypart) : DAYPARTS.length;
  for (const o of occ) {
    if (o.up_for_grabs) {
      household.total++;
      if (o.done) household.done++;
      continue;
    }
    const p = o.profile_id ? progress[o.profile_id] : undefined;
    if (!p) continue;
    if (o.type === 'routine' && o.daypart) {
      const part = (p.parts[o.daypart] ??= { done: 0, total: 0 });
      part.total++;
      if (o.done) part.done++;
      if (DAYPARTS.indexOf(o.daypart) > limit) continue;
    }
    p.total++;
    if (o.done) p.done++;
  }
  for (const c of completions) {
    if (c.date !== date || !c.profile_id) continue;
    const p = progress[c.profile_id];
    if (p) p.stars_today += c.stars_awarded;
  }
  return { progress, household };
}
