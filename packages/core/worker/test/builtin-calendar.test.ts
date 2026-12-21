import { beforeEach, describe, expect, it } from 'vitest';
import type { CalendarEventView, CalendarEventsResponse } from '@fd/shared';
import { decodeEventId, encodeEventId } from '../src/calendar/ids.ts';
import { getDb } from '../src/db/index.ts';
import { calendarEvents } from '../src/db/schema.ts';
import { BuiltinCalendarProvider } from '../src/providers/builtin-calendar.ts';
import type { Clock } from '../src/providers/types.ts';
import { env, householdSend, requestsWith, signedInRequest, type SignedIn } from './helpers.ts';

/**
 * The built-in calendar over HTTP (CALENDAR_PROVIDER=builtin, no Google client): create, read, and edit or remove by scope.
 * Toronto zone: daylight saving starts Sunday 2026-03-08 and ends Sunday 2026-11-01.
 */
const BUILTIN = 'builtin';
const clock: Clock = { now: () => Date.UTC(2026, 9, 12, 19, 20), timezone: 'America/Toronto', fixed: true };

/** A signed-in adult whose requests run the built-in calendar. */
async function asBuiltin(who = 'morgan'): Promise<SignedIn> {
  const { cookie } = await signedInRequest(who);
  return requestsWith(cookie, householdSend({ CALENDAR_PROVIDER: 'builtin' }));
}

/** The raw event id (no calendar, no day) inside a client id. */
const raw = (id: string) => decodeEventId(id)!.eventId;
/** The client id of one occurrence of a series (the day is the occurrence's own). */
const occurrence = (seriesId: string, day: string) => encodeEventId(BUILTIN, `${raw(seriesId)}@${day}`);

/** The events shown over [from, to], meals and birthdays left out, in start order. */
async function shown(as: SignedIn, from: string, to: string): Promise<CalendarEventView[]> {
  const res = await as.get(`/api/calendar/events?from=${from}&to=${to}`);
  expect(res.status).toBe(200);
  const body = await as.json<CalendarEventsResponse>(res);
  return body.events.filter((e) => !e.kind).sort((a, b) => a.start.localeCompare(b.start));
}

async function create(as: SignedIn, body: Record<string, unknown>): Promise<CalendarEventView> {
  const res = await as.post('/api/calendar/events', { title: 'Ballet', all_day: false, member_ids: [], ...body });
  expect(res.status).toBe(201);
  return as.json<CalendarEventView>(res);
}

const MONDAY_BALLET = {
  title: 'Ballet',
  start: '2026-03-02T09:00:00-05:00',
  end: '2026-03-02T10:00:00-05:00',
  rrule: 'FREQ=WEEKLY;COUNT=4;BYDAY=MO',
};

beforeEach(async () => {
  await getDb(env.DB).delete(calendarEvents);
});

describe('built-in calendar: one event', () => {
  it('creates, reads and labels a timed event with its source', async () => {
    const as = await asBuiltin();
    const ev = await create(as, { title: 'Dentist', start: '2026-03-04T09:30:00-05:00', end: '2026-03-04T10:00:00-05:00', location: 'Main Street', notes: 'Bring the card' });
    expect(decodeEventId(ev.id)?.calendarId).toBe(BUILTIN);
    expect(ev).toMatchObject({ source: 'builtin', location: 'Main Street', notes: 'Bring the card' });
    const [got] = await shown(as, '2026-03-04', '2026-03-04');
    expect(got).toMatchObject({ title: 'Dentist', start: '2026-03-04T09:30:00-05:00', end: '2026-03-04T10:00:00-05:00', source: 'builtin' });
  });

  it('shows a multi-day event on every day it touches', async () => {
    const as = await asBuiltin();
    await create(as, { title: 'Cottage', start: '2026-03-06T18:00:00-05:00', end: '2026-03-08T12:00:00-04:00' });
    expect((await shown(as, '2026-03-07', '2026-03-07')).map((e) => e.title)).toEqual(['Cottage']);
    expect(await shown(as, '2026-03-09', '2026-03-09')).toEqual([]);
  });

  it('takes a member without a calendar of their own (the built-in calendar takes anyone)', async () => {
    const as = await asBuiltin();
    const ev = await create(as, { member_ids: ['nora'], start: '2026-03-04T15:00:00-05:00', end: '2026-03-04T16:00:00-05:00' });
    expect(ev.members.map((m) => m.id)).toEqual(['nora']);
  });

  it('answers 400 for an event id of a calendar this household does not read', async () => {
    const as = await asBuiltin();
    const foreign = encodeEventId('someone-else@example.com', 'x');
    const res = await as.patch(`/api/calendar/events/${encodeURIComponent(foreign)}`, { title: 'Nope' });
    expect(res.status).toBe(400);
  });
});

describe('built-in calendar: a weekly series and daylight saving time', () => {
  it('keeps 09:00 on the wall clock across the March change', async () => {
    const as = await asBuiltin();
    await create(as, MONDAY_BALLET);
    const starts = (await shown(as, '2026-03-01', '2026-03-31')).map((e) => e.start);
    expect(starts).toEqual([
      '2026-03-02T09:00:00-05:00',
      '2026-03-09T09:00:00-04:00',
      '2026-03-16T09:00:00-04:00',
      '2026-03-23T09:00:00-04:00',
    ]);
  });

  it('keeps 09:00 on the wall clock across the November change', async () => {
    const as = await asBuiltin();
    await create(as, { title: 'Choir', start: '2026-10-26T09:00:00-04:00', end: '2026-10-26T10:00:00-04:00', rrule: 'FREQ=WEEKLY;COUNT=3;BYDAY=MO' });
    const starts = (await shown(as, '2026-10-25', '2026-11-10')).map((e) => e.start);
    expect(starts).toEqual(['2026-10-26T09:00:00-04:00', '2026-11-02T09:00:00-05:00', '2026-11-09T09:00:00-05:00']);
  });

  it('ends a series at UNTIL', async () => {
    const as = await asBuiltin();
    await create(as, { title: 'Swim', start: '2026-03-02T08:00:00-05:00', end: '2026-03-02T08:30:00-05:00', rrule: 'FREQ=DAILY;UNTIL=20260304T235959Z' });
    expect((await shown(as, '2026-03-01', '2026-03-31')).map((e) => e.start)).toEqual([
      '2026-03-02T08:00:00-05:00',
      '2026-03-03T08:00:00-05:00',
      '2026-03-04T08:00:00-05:00',
    ]);
  });

  it('shows an all-day series on its days, each with an exclusive end', async () => {
    const as = await asBuiltin();
    await create(as, { title: 'Market', all_day: true, start: '2026-03-06', end: '2026-03-07', rrule: 'FREQ=WEEKLY;COUNT=3;BYDAY=FR' });
    const days = await shown(as, '2026-03-01', '2026-03-31');
    expect(days.map((e) => [e.start, e.end, e.all_day])).toEqual([
      ['2026-03-06', '2026-03-07', true],
      ['2026-03-13', '2026-03-14', true],
      ['2026-03-20', '2026-03-21', true],
    ]);
  });
});

describe('built-in calendar: editing and removing a repeat by scope', () => {
  it('this: one occurrence moves, the others keep their time', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    const res = await as.patch(`/api/calendar/events/${encodeURIComponent(occurrence(series.id, '2026-03-09'))}?scope=this&date=2026-03-09`, {
      title: 'Ballet (moved)',
      start: '2026-03-09T10:30:00-04:00',
      end: '2026-03-09T11:00:00-04:00',
    });
    expect(res.status).toBe(200);
    expect((await shown(as, '2026-03-01', '2026-03-31')).map((e) => [e.start, e.title])).toEqual([
      ['2026-03-02T09:00:00-05:00', 'Ballet'],
      ['2026-03-09T10:30:00-04:00', 'Ballet (moved)'],
      ['2026-03-16T09:00:00-04:00', 'Ballet'],
      ['2026-03-23T09:00:00-04:00', 'Ballet'],
    ]);
  });

  it('this: removing one occurrence leaves the rest of the series', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    const res = await as.del(`/api/calendar/events/${encodeURIComponent(occurrence(series.id, '2026-03-16'))}?scope=this&date=2026-03-16`);
    expect(res.status).toBe(204);
    expect((await shown(as, '2026-03-01', '2026-03-31')).map((e) => e.start.slice(0, 10))).toEqual(['2026-03-02', '2026-03-09', '2026-03-23']);
  });

  it('following: the series stops before the occurrence and a new one carries on from it', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    const res = await as.patch(`/api/calendar/events/${encodeURIComponent(occurrence(series.id, '2026-03-16'))}?scope=following&date=2026-03-16`, {
      title: 'Ballet (new term)',
    });
    expect(res.status).toBe(200);
    expect((await shown(as, '2026-03-01', '2026-03-31')).map((e) => [e.start.slice(0, 10), e.title])).toEqual([
      ['2026-03-02', 'Ballet'],
      ['2026-03-09', 'Ballet'],
      ['2026-03-16', 'Ballet (new term)'],
      ['2026-03-23', 'Ballet (new term)'],
    ]);
  });

  it('following from the first occurrence is the whole series', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    await as.patch(`/api/calendar/events/${encodeURIComponent(occurrence(series.id, '2026-03-02'))}?scope=following&date=2026-03-02`, { title: 'All of it' });
    expect((await shown(as, '2026-03-01', '2026-03-31')).map((e) => e.title)).toEqual(['All of it', 'All of it', 'All of it', 'All of it']);
  });

  it('all: a time changed on one occurrence moves the whole series to that time', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    await as.patch(`/api/calendar/events/${encodeURIComponent(occurrence(series.id, '2026-03-16'))}?scope=all&date=2026-03-16`, {
      start: '2026-03-16T08:00:00-04:00',
      end: '2026-03-16T09:00:00-04:00',
    });
    expect((await shown(as, '2026-03-01', '2026-03-31')).map((e) => e.start)).toEqual([
      '2026-03-02T08:00:00-05:00',
      '2026-03-09T08:00:00-04:00',
      '2026-03-16T08:00:00-04:00',
      '2026-03-23T08:00:00-04:00',
    ]);
  });

  it('all: removing the series removes every occurrence', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    expect((await as.del(`/api/calendar/events/${encodeURIComponent(series.id)}?scope=all`)).status).toBe(204);
    expect(await shown(as, '2026-03-01', '2026-03-31')).toEqual([]);
  });

  it('answers 400 when a repeat is changed for this occurrence without its day', async () => {
    const as = await asBuiltin();
    const series = await create(as, MONDAY_BALLET);
    const res = await as.patch(`/api/calendar/events/${encodeURIComponent(series.id)}?scope=this`, { title: 'Nope' });
    expect(res.status).toBe(400);
  });
});

describe('built-in calendar: the meal marks the meal sync writes', () => {
  it('keeps the colour and the meal key, and can be changed and removed by id', async () => {
    const provider = new BuiltinCalendarProvider(getDb(env.DB), clock);
    const mark = { colorId: '5', key: '2026-03-06:dinner' };
    const ev = await provider.create({ title: 'Dinner: tacos', all_day: false, start: '2026-03-06T18:00:00-05:00', end: '2026-03-06T19:00:00-05:00', member_ids: [], location: null, notes: null, rrule: null }, mark);
    expect(ev).toMatchObject({ kind: 'meal', color: '5', source: 'builtin' });
    const changed = await provider.update(ev.id, { title: 'Dinner: soup' }, undefined, undefined, { colorId: '7', key: '2026-03-06:dinner' });
    expect(changed).toMatchObject({ title: 'Dinner: soup', kind: 'meal', color: '7' });
    expect(await provider.remove(ev.id)).toBe(true);
    expect(await provider.get(ev.id)).toBeNull();
  });
});
