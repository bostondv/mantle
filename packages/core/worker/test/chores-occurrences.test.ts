import { describe, expect, it } from 'vitest';
import {
  daypartAt, occurrencesForDay, occurrencesForRange, progressFor, scheduledDates, sortOccurrences,
  type ChoreDef, type CompletionRow, type ExceptionRow,
} from '../src/chores/occurrences.ts';

const TZ = 'America/Toronto';
const def = (o: Partial<ChoreDef> & { id: string }): ChoreDef => ({
  title: o.id, emoji: null, type: 'chore', up_for_grabs: false, rrule: null, start_date: '2026-09-01', until_date: null,
  time: null, daypart: null, stars: 0, notes: null, profile_ids: ['nora'], ...o,
});
const comp = (chore_id: string, profile_id: string | null, date: string, at = '2026-10-12T12:00:00-04:00', stars = 0, id = 1): CompletionRow => ({
  id, chore_id, profile_id, date, completed_by: profile_id, completed_at: Date.parse(at), stars_awarded: stars,
});
const input = (chores: ChoreDef[], completions: CompletionRow[] = [], exceptions: ExceptionRow[] = []) => ({ chores, exceptions, completions, tz: TZ });

describe('scheduledDates', () => {
  it('expands daily and weekly rules, one-offs, and series bounds', () => {
    const weekly = def({ id: 'w', rrule: 'FREQ=WEEKLY;BYDAY=MO,WE', start_date: '2026-10-01', until_date: '2026-10-14' });
    expect(scheduledDates(weekly, [], '2026-09-25', '2026-10-31')).toEqual(['2026-10-05', '2026-10-07', '2026-10-12', '2026-10-14']);
    expect(scheduledDates(def({ id: 'o', start_date: '2026-10-12' }), [], '2026-10-01', '2026-10-31')).toEqual(['2026-10-12']);
    expect(scheduledDates(def({ id: 'o', start_date: '2026-10-12' }), [], '2026-10-13', '2026-10-31')).toEqual([]);
  });

  it('is wall-clock correct across the Nov 1 2026 DST change in Toronto', () => {
    const daily = def({ id: 'd', rrule: 'FREQ=DAILY', start_date: '2026-10-28' });
    expect(scheduledDates(daily, [], '2026-10-30', '2026-11-03')).toEqual(['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03']);
    const sunday = def({ id: 's', rrule: 'FREQ=WEEKLY;BYDAY=SU', start_date: '2026-10-01' });
    expect(scheduledDates(sunday, [], '2026-10-20', '2026-11-10')).toEqual(['2026-10-25', '2026-11-01', '2026-11-08']);
    const [d1] = occurrencesForRange(input([def({ id: 't', rrule: 'FREQ=DAILY', time: '17:00', start_date: '2026-10-31' })]), '2026-10-31', '2026-10-31');
    const [d2] = occurrencesForRange(input([def({ id: 't', rrule: 'FREQ=DAILY', time: '17:00', start_date: '2026-10-31' })]), '2026-11-01', '2026-11-01');
    expect(d1!.due_at).toBe(Date.parse('2026-10-31T17:00:00-04:00'));
    expect(d2!.due_at).toBe(Date.parse('2026-11-01T17:00:00-05:00'));
    // the 24 h between 17:00 on consecutive days becomes 25 h across the change
    expect(d2!.due_at! - d1!.due_at!).toBe(25 * 3600_000);
  });

  it('applies skip and moved exceptions', () => {
    const c = def({ id: 'c', rrule: 'FREQ=DAILY', start_date: '2026-10-10' });
    const ex: ExceptionRow[] = [
      { chore_id: 'c', date: '2026-10-11', kind: 'skip', moved_to: null },
      { chore_id: 'c', date: '2026-10-12', kind: 'moved', moved_to: '2026-10-20' },
      { chore_id: 'other', date: '2026-10-13', kind: 'skip', moved_to: null },
    ];
    expect(scheduledDates(c, ex, '2026-10-10', '2026-10-14')).toEqual(['2026-10-10', '2026-10-13', '2026-10-14']);
    expect(scheduledDates(c, ex, '2026-10-19', '2026-10-21')).toContain('2026-10-20');
  });

  it('rejects unsupported rules', () => {
    expect(() => scheduledDates(def({ id: 'x', rrule: 'FREQ=HOURLY' }), [], '2026-10-01', '2026-10-02')).toThrow();
  });
});

describe('late rules', () => {
  const sun = def({ id: 'sun', rrule: 'FREQ=WEEKLY;BYDAY=SU' });
  it('a missed chore stays on today marked N days late until ticked', () => {
    const occ = occurrencesForDay(input([sun]), '2026-10-13', '2026-10-13');
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ date: '2026-10-11', late_days: 2, done: false });
  });
  it('a ticked chore does not carry over, except the day it was ticked late', () => {
    const done = comp('sun', 'nora', '2026-10-11', '2026-10-12T10:00:00-04:00');
    expect(occurrencesForDay(input([sun], [done]), '2026-10-13', '2026-10-13')).toHaveLength(0);
    const onTheDay = occurrencesForDay(input([sun], [done]), '2026-10-12', '2026-10-12');
    expect(onTheDay[0]).toMatchObject({ date: '2026-10-11', late_days: 1, done: true });
  });
  it('shows only the newest copy when the next one comes due first', () => {
    const daily = def({ id: 'dl', rrule: 'FREQ=DAILY', start_date: '2026-10-01' });
    const occ = occurrencesForDay(input([daily]), '2026-10-13', '2026-10-13');
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ date: '2026-10-13', late_days: 0 });
  });
  it('a one-off carries over', () => {
    const occ = occurrencesForDay(input([def({ id: 'one', start_date: '2026-10-10' })]), '2026-10-12', '2026-10-12');
    expect(occ[0]).toMatchObject({ late_days: 2, date: '2026-10-10' });
  });
  it('routines never carry over', () => {
    const r = def({ id: 'r', type: 'routine', daypart: 'morning', rrule: 'FREQ=WEEKLY;BYDAY=SU' });
    expect(occurrencesForDay(input([r]), '2026-10-12', '2026-10-12')).toHaveLength(0);
  });
  it('only today carries over: other days show what was scheduled', () => {
    expect(occurrencesForDay(input([sun]), '2026-10-13', '2026-10-12')).toHaveLength(0); // tomorrow
    expect(occurrencesForDay(input([sun]), '2026-10-12', '2026-10-13')).toHaveLength(0); // yesterday
    expect(occurrencesForDay(input([sun]), '2026-10-11', '2026-10-13')).toHaveLength(1);
  });
  it('a skipped day does not count as missed', () => {
    const ex: ExceptionRow[] = [{ chore_id: 'sun', date: '2026-10-11', kind: 'skip', moved_to: null }];
    const fresh = { ...sun, start_date: '2026-10-11' };
    expect(occurrencesForDay(input([fresh], [], ex), '2026-10-12', '2026-10-12')).toHaveLength(0);
  });
});

describe('copies, up for grabs, ordering and progress', () => {
  it('makes a copy per profile with its own completion', () => {
    const c = def({ id: 'two', rrule: 'FREQ=DAILY', profile_ids: ['nora', 'felix'] });
    const occ = occurrencesForDay(input([c], [comp('two', 'felix', '2026-10-12')]), '2026-10-12', '2026-10-12');
    expect(occ.map((o) => [o.profile_id, o.done])).toEqual([['nora', false], ['felix', true]]);
  });
  it('up for grabs: one copy a day, claimed by whoever ticked it', () => {
    const c = def({ id: 'ufg', rrule: 'FREQ=DAILY', up_for_grabs: true, profile_ids: [], stars: 1 });
    const open = occurrencesForDay(input([c]), '2026-10-12', '2026-10-12');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ profile_id: null, done: false });
    const taken = occurrencesForDay(input([c], [comp('ufg', 'felix', '2026-10-12')]), '2026-10-12', '2026-10-12');
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({ profile_id: 'felix', done: true, completed_by: 'felix' });
  });
  it('orders by member, routines before chores, then late and timed', () => {
    const chores = [
      def({ id: 'timed', time: '17:00', start_date: '2026-10-12' }),
      def({ id: 'plain', start_date: '2026-10-12' }),
      def({ id: 'late', start_date: '2026-10-11' }),
      def({ id: 'eve', type: 'routine', daypart: 'evening', rrule: 'FREQ=DAILY' }),
      def({ id: 'morn', type: 'routine', daypart: 'morning', rrule: 'FREQ=DAILY' }),
      def({ id: 'felix', profile_ids: ['felix'], start_date: '2026-10-12' }),
      def({ id: 'house', up_for_grabs: true, profile_ids: [], start_date: '2026-10-12' }),
    ];
    const occ = sortOccurrences(occurrencesForDay(input(chores), '2026-10-12', '2026-10-12'), ['morgan', 'jamie', 'nora', 'felix']);
    expect(occ.map((o) => o.chore_id)).toEqual(['morn', 'eve', 'late', 'plain', 'timed', 'felix', 'house']);
  });
  it('daypart boundaries', () => {
    expect(daypartAt(Date.parse('2026-10-12T11:59:00-04:00'), TZ)).toBe('morning');
    expect(daypartAt(Date.parse('2026-10-12T15:20:00-04:00'), TZ)).toBe('afternoon');
    expect(daypartAt(Date.parse('2026-10-12T17:00:00-04:00'), TZ)).toBe('evening');
  });
  it('progress hides later parts from the headline but keeps part counts', () => {
    const chores = [
      def({ id: 'm', type: 'routine', daypart: 'morning', rrule: 'FREQ=DAILY' }),
      def({ id: 'e', type: 'routine', daypart: 'evening', rrule: 'FREQ=DAILY' }),
      def({ id: 'c', rrule: 'FREQ=DAILY', stars: 2 }),
    ];
    const done = [comp('m', 'nora', '2026-10-12'), comp('c', 'nora', '2026-10-12', undefined, 2, 2)];
    const occ = occurrencesForDay(input(chores, done), '2026-10-12', '2026-10-12');
    const { progress } = progressFor(['nora'], occ, done, '2026-10-12', 'afternoon');
    expect(progress.nora).toEqual({ done: 2, total: 2, parts: { morning: { done: 1, total: 1 }, evening: { done: 0, total: 1 } }, stars_today: 2 });
    expect(progressFor(['nora'], occ, done, '2026-10-12', null).progress.nora).toMatchObject({ done: 2, total: 3 });
  });
});
