import { beforeEach, describe, expect, it } from 'vitest';
import type { CalendarEventsResponse, CalendarEventView } from '@fd/shared';
import calendarFixture from '../../../../fixtures/calendar.json';
import { decodeEventId, encodeEventId } from '../src/calendar/ids.ts';
import { getDb } from '../src/db/index.ts';
import { mockCalendarEvents } from '../src/db/schema.ts';
import { env, frameSignedIn, signedInRequest } from './helpers.ts';

/** The test D1 starts empty: load the calendar fixture before each test. */
async function seedCalendar() {
  const db = getDb(env.DB);
  await db.delete(mockCalendarEvents);
  for (const e of calendarFixture.events) await db.insert(mockCalendarEvents).values({ ...e, updated_at: 0 });
}

const FAMILY = 'mock-family';
/** The client id of an event (or one occurrence of it) in a calendar. */
const eid = (id: string, calendar = FAMILY) => encodeEventId(calendar, id);
/** The calendar an event id names. */
const calendarOf = (id: string) => decodeEventId(id)?.calendarId;
/** The raw (Google or mock) event ids of a response, in order. */
const rawIds = (events: CalendarEventView[]) => events.map((e) => decodeEventId(e.id)!.eventId);

const range = (from: string, to: string) => `/api/calendar/events?from=${from}&to=${to}`;
const base = { all_day: false, start: '2026-10-20T09:00:00-04:00', end: '2026-10-20T10:00:00-04:00', member_ids: [] as string[] };

describe('calendar events', () => {
  beforeEach(seedCalendar);

  it('expands weekly repeats across the week of 2026-10-12', async () => {
    const as = await signedInRequest();
    const res = await as.get(range('2026-10-12', '2026-10-18'));
    expect(res.status).toBe(200);
    const body = await as.json<CalendarEventsResponse>(res);
    expect(body.from).toBe('2026-10-12');
    expect(body.to).toBe('2026-10-18');
    const byId = new Map(body.events.map((e) => [e.id, e]));

    // Soccer repeats on Mondays and Wednesdays (from 2026-09-14); the week has the 12th and the 14th.
    expect(byId.has(eid('ev-soccer@2026-10-12'))).toBe(true);
    expect(byId.has(eid('ev-soccer@2026-10-13'))).toBe(false);
    const wed = byId.get(eid('ev-soccer@2026-10-14'))!;
    expect(wed).toMatchObject({
      series_id: eid('ev-soccer'),
      all_day: false,
      start: '2026-10-14T16:30:00-04:00',
      end: '2026-10-14T18:00:00-04:00',
      location: 'Soccer fields',
      member_ids: ['nora'],
      members: [], // Nora has no calendar, so the practice is the whole family's
    });

    // Garbage night repeats on Mondays only, all-day with an exclusive end; the family (no members) has no colour.
    expect(byId.get(eid('ev-garbage@2026-10-12'))).toMatchObject({ all_day: true, start: '2026-10-12', end: '2026-10-13', members: [] });
    expect(body.events.filter((e) => e.id.startsWith(`${eid('ev-garbage')}@`)).map((e) => e.id)).toEqual([eid('ev-garbage@2026-10-12')]);
  });

  it('says when it was read: the mock is read live, so now', async () => {
    const as = await signedInRequest();
    const body = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-12', '2026-10-12')));
    expect(body.cached_at).toBe(Date.UTC(2026, 9, 12, 19, 20));
  });

  it('treats the end date of an all-day event as exclusive', async () => {
    const as = await signedInRequest();
    const ids = async (from: string, to: string) => rawIds((await as.json<CalendarEventsResponse>(await as.get(range(from, to)))).events);

    // Montreal runs 13th to 15th (end 2026-10-16 is exclusive).
    expect(await ids('2026-10-15', '2026-10-15')).toContain('ev-montreal');
    expect(await ids('2026-10-16', '2026-10-16')).not.toContain('ev-montreal');
    // Pajama Day is the 12th only.
    expect(await ids('2026-10-12', '2026-10-12')).toContain('ev-pajama-day');
    expect(await ids('2026-10-13', '2026-10-13')).not.toContain('ev-pajama-day');

    const montreal = (await as.json<CalendarEventsResponse>(await as.get(range('2026-10-13', '2026-10-13')))).events.find(
      (e) => e.id === eid('ev-montreal', 'mock-morgan'),
    );
    expect(montreal).toMatchObject({ all_day: true, start: '2026-10-13', end: '2026-10-16', members: [{ id: 'morgan' }] });
  });

  it('keeps the wall-clock time of repeats across the 1 November DST change', async () => {
    const as = await signedInRequest();
    const res = await as.post('/api/calendar/events', {
      title: 'Bins out',
      all_day: false,
      start: '2026-10-26T10:00:00-04:00',
      end: '2026-10-26T10:30:00-04:00',
      member_ids: ['morgan'],
      rrule: 'FREQ=WEEKLY',
    });
    expect(res.status).toBe(201);
    const created = await as.json<CalendarEventView>(res);
    const body = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-26', '2026-11-02')));
    const repeats = body.events.filter((e) => e.id.startsWith(`${created.id}@`));
    expect(repeats.map((e) => [e.start, e.end])).toEqual([
      ['2026-10-26T10:00:00-04:00', '2026-10-26T10:30:00-04:00'],
      ['2026-11-02T10:00:00-05:00', '2026-11-02T10:30:00-05:00'],
    ]);
  });

  it('creates an all-day event and resolves member colours', async () => {
    const as = await signedInRequest();
    const res = await as.post('/api/calendar/events', {
      title: 'Swim meet',
      all_day: true,
      start: '2026-10-24',
      end: '2026-10-25',
      member_ids: ['felix', 'jamie'],
      location: 'Community pool',
      added_by: 'jamie',
    });
    expect(res.status).toBe(201);
    const ev = await as.json<CalendarEventView>(res);
    expect(ev).toMatchObject({
      title: 'Swim meet',
      all_day: true,
      start: '2026-10-24',
      end: '2026-10-25',
      location: 'Community pool',
      created_by: 'morgan', // a phone records its own member; added_by is only honoured from a frame
    });
    expect(ev.members.map((m) => m.id)).toEqual(['felix', 'jamie']);
    const on24 = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-24', '2026-10-24')));
    expect(on24.events.map((e) => e.id)).toContain(ev.id);
    const on25 = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-25', '2026-10-25')));
    expect(on25.events.map((e) => e.id)).not.toContain(ev.id);
  });

  it('stores timed events in the house offset', async () => {
    const as = await signedInRequest();
    const res = await as.post('/api/calendar/events', {
      title: 'Call',
      all_day: false,
      start: '2026-10-20T12:00:00Z',
      end: '2026-10-20T13:00:00Z',
      member_ids: [],
    });
    expect(res.status).toBe(201);
    expect(await as.json<CalendarEventView>(res)).toMatchObject({
      start: '2026-10-20T08:00:00-04:00',
      end: '2026-10-20T09:00:00-04:00',
    });
  });

  it.each([
    ['a missing title', { ...base, title: '' }, 'invalid_request'],
    ['an unknown member', { ...base, title: 'x', member_ids: ['nobody'] }, 'invalid_request'],
    ['an unknown added_by', { ...base, title: 'x', added_by: 'nobody' }, 'invalid_request'],
    ['a member without a calendar', { ...base, title: 'x', member_ids: ['nora'] }, 'invalid_request'],
    ['a member without a calendar among others', { ...base, title: 'x', member_ids: ['morgan', 'nora'] }, 'invalid_request'],
    ['a timed end before start', { ...base, title: 'x', end: '2026-10-20T08:00:00-04:00' }, 'invalid_times'],
    ['a timed event with dates', { ...base, title: 'x', start: '2026-10-20', end: '2026-10-21' }, 'invalid_times'],
    ['an all-day event with times', { ...base, title: 'x', all_day: true }, 'invalid_times'],
    ['an all-day end equal to start', { ...base, title: 'x', all_day: true, start: '2026-10-20', end: '2026-10-20' }, 'invalid_times'],
    ['an impossible date', { ...base, title: 'x', all_day: true, start: '2026-02-30', end: '2026-03-01' }, 'invalid_times'],
    ['a secondly repeat', { ...base, title: 'x', rrule: 'FREQ=SECONDLY' }, 'invalid_request'],
    ['a repeat that is not a rule', { ...base, title: 'x', rrule: 'every tuesday' }, 'invalid_request'],
    ['a repeat with DTSTART', { ...base, title: 'x', rrule: 'DTSTART=20260101T000000;FREQ=DAILY' }, 'invalid_request'],
  ])('POST rejects %s with 400', async (_, body, code) => {
    const as = await signedInRequest();
    const res = await as.post('/api/calendar/events', body);
    expect(res.status).toBe(400);
    expect(await as.json<{ error: string }>(res)).toMatchObject({ error: code });
  });

  it.each([
    ['from after to', '/api/calendar/events?from=2026-10-13&to=2026-10-12'],
    ['an impossible date', '/api/calendar/events?from=2026-02-30&to=2026-03-01'],
    ['a missing from', '/api/calendar/events?to=2026-10-18'],
    ['a range over 366 days', '/api/calendar/events?from=2026-01-01&to=2027-01-02'],
  ])('GET rejects %s with 400', async (_, path) => {
    const as = await signedInRequest();
    expect((await as.get(path)).status).toBe(400);
  });

  it('accepts a range of exactly 366 days', async () => {
    const as = await signedInRequest();
    expect((await as.get(range('2026-01-01', '2027-01-01'))).status).toBe(200);
  });

  it('PATCH changes fields, clears the location, and validates the result', async () => {
    const as = await signedInRequest();
    const id = eid('ev-dentist');
    const res = await as.patch(`/api/calendar/events/${id}`, { title: 'Dentist (moved)', location: null });
    expect(res.status).toBe(200);
    expect(await as.json<CalendarEventView>(res)).toMatchObject({ id, title: 'Dentist (moved)', location: null });

    // End before the stored start is rejected.
    const bad = await as.patch(`/api/calendar/events/${id}`, { end: '2026-10-12T11:00:00-04:00' });
    expect(bad.status).toBe(400);
    // Switching a timed event to all-day needs dates.
    expect((await as.patch(`/api/calendar/events/${id}`, { all_day: true })).status).toBe(400);
    // Nothing to change, and unknown events.
    expect((await as.patch(`/api/calendar/events/${id}`, {})).status).toBe(400);
    expect((await as.patch(`/api/calendar/events/${eid('ev-nope')}`, { title: 'x' })).status).toBe(404);
  });

  it('PATCH and DELETE refuse an id that is not a calendar of this household', async () => {
    const as = await signedInRequest();
    const foreign = encodeEventId('someone-else@example.com', 'ev-dentist');
    expect((await as.patch(`/api/calendar/events/${foreign}`, { title: 'x' })).status).toBe(400);
    expect((await as.del(`/api/calendar/events/${foreign}`)).status).toBe(400);
    // a tampered or made-up id
    expect((await as.patch('/api/calendar/events/ev-dentist', { title: 'x' })).status).toBe(400);
    expect((await as.del(`/api/calendar/events/${eid('ev-dentist').replace(/^./, '!')}`)).status).toBe(400);
    expect((await as.del(`/api/calendar/events/${encodeEventId('mock-family', 'ev dentist')}`)).status).toBe(400);
    expect((await as.del('/api/calendar/events/bW9jay1mYW1pbHk')).status).toBe(400);
  });

  it('merges the members’ birthdays into the range, and PATCH and DELETE refuse their ids', async () => {
    const as = await signedInRequest();
    const body = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-19', '2026-10-21')));
    const birthdays = body.events.filter((e) => e.kind === 'birthday');
    expect(birthdays.map((e) => [e.id, e.calendar_id, e.start, e.end, e.all_day, e.age, e.title])).toEqual([
      ['birthday:morgan:2026', 'birthdays', '2026-10-20', '2026-10-21', true, 43, "Morgan's birthday"],
      ['birthday:nora:2026', 'birthdays', '2026-10-20', '2026-10-21', true, 7, "Nora's birthday"],
    ]);
    // Nora has no calendar of her own, but her birthday still names her
    expect(birthdays[1]?.member_ids).toEqual(['nora']);
    expect(birthdays[1]?.members).toEqual([{ id: 'nora', name: 'Nora', color: '#1FA36E' }]);
    expect((await as.patch('/api/calendar/events/birthday:morgan:2026', { title: 'x' })).status).toBe(400);
    expect((await as.del('/api/calendar/events/birthday:morgan:2026')).status).toBe(400);
  });

  it('PATCH and DELETE of a repeat support scope=all only', async () => {
    const as = await signedInRequest();
    const patch = await as.patch(`/api/calendar/events/${eid('ev-soccer@2026-10-14')}?scope=this&date=2026-10-14`, { title: 'Soccer' });
    expect(patch.status).toBe(501);
    expect((await as.del(`/api/calendar/events/${eid('ev-soccer@2026-10-14')}?scope=following&date=2026-10-14`)).status).toBe(501);
  });

  it('PATCH of one occurrence with its date edits the series without moving it', async () => {
    const as = await signedInRequest();
    // Soccer starts 2026-09-14 (a Monday). Editing the 14 October occurrence to 17:00 keeps the series start day.
    const res = await as.patch(`/api/calendar/events/${eid('ev-soccer@2026-10-14')}?scope=all&date=2026-10-14`, {
      start: '2026-10-14T17:00:00-04:00',
      end: '2026-10-14T18:30:00-04:00',
    });
    expect(res.status).toBe(200);
    expect(await as.json<CalendarEventView>(res)).toMatchObject({
      id: eid('ev-soccer'),
      start: '2026-09-14T17:00:00-04:00',
      end: '2026-09-14T18:30:00-04:00',
    });
    const week = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-12', '2026-10-18')));
    expect(week.events.find((e) => e.id === eid('ev-soccer@2026-10-14'))).toMatchObject({ start: '2026-10-14T17:00:00-04:00' });
  });

  it('DELETE removes an event, and a repeat is removed with its series', async () => {
    const as = await signedInRequest();
    expect((await as.del(`/api/calendar/events/${eid('ev-soccer@2026-10-14')}?scope=all`)).status).toBe(204);
    const week = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-12', '2026-10-18')));
    expect(week.events.some((e) => e.id.startsWith(eid('ev-soccer')))).toBe(false);

    expect((await as.del(`/api/calendar/events/${eid('ev-dropoff-mon', 'mock-morgan')}`)).status).toBe(204);
    expect((await as.del(`/api/calendar/events/${eid('ev-dropoff-mon', 'mock-morgan')}`)).status).toBe(404);
  });

  it('GET has an etag and answers 304 while nothing changes', async () => {
    const as = await signedInRequest();
    const url = range('2026-10-12', '2026-10-18');
    const first = await as.get(url);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();

    const same = await as.get(url, { headers: { 'if-none-match': etag! } });
    expect(same.status).toBe(304);

    await as.post('/api/calendar/events', { title: 'New', all_day: true, start: '2026-10-15', end: '2026-10-16', member_ids: [] });
    const changed = await as.get(url, { headers: { 'if-none-match': etag! } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
  });
});

describe('calendars: reading, attribution and where events are written', () => {
  beforeEach(seedCalendar);

  it('says which members have a calendar of their own', async () => {
    const as = await signedInRequest();
    const body = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-12', '2026-10-12')));
    expect(body.calendar_members).toEqual(['morgan', 'jamie', 'felix']);
  });

  it('shows every person’s events: the person filter is client-side only', async () => {
    const as = await signedInRequest();
    const ids = rawIds((await as.json<CalendarEventsResponse>(await as.get(range('2026-10-12', '2026-10-18')))).events);
    // Nora has no calendar, so her events sit on the family calendar, and they still come back.
    expect(ids).toEqual(expect.arrayContaining(['ev-art-club', 'ev-piano-mon', 'ev-dropoff-mon', 'ev-gym-tue', 'ev-hazel-bday']));
  });

  it('attributes a member calendar event to its member and a family event to its tag', async () => {
    const as = await signedInRequest();
    const body = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-12', '2026-10-13')));
    const byRaw = new Map(body.events.map((e) => [decodeEventId(e.id)!.eventId, e]));
    expect(byRaw.get('ev-dropoff-mon')).toMatchObject({ calendar_id: 'mock-morgan', members: [{ id: 'morgan' }] });
    expect(byRaw.get('ev-gym-tue')).toMatchObject({ calendar_id: 'mock-jamie', members: [{ id: 'jamie' }] });
    expect(byRaw.get('ev-dentist')).toMatchObject({ calendar_id: FAMILY, member_ids: ['nora', 'jamie'], members: [{ id: 'jamie' }] });
  });

  it('leaves a member without a calendar out of members; an event with only them on it is the whole family', async () => {
    const db = getDb(env.DB);
    const row = { calendar_id: FAMILY, start: '2026-10-21T18:00:00-04:00', end: '2026-10-21T20:00:00-04:00', all_day: false, location: null, notes: null, rrule: null, created_by: null, updated_at: 0 };
    await db.insert(mockCalendarEvents).values([
      { ...row, id: 'ev-cinema', title: 'Cinema', member_ids: ['nora', 'felix'] },
      { ...row, id: 'ev-nora-only', title: 'Nora only', member_ids: ['nora'] },
    ]);
    const as = await signedInRequest();
    const body = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-21', '2026-10-21')));
    const byRaw = new Map(body.events.map((e) => [decodeEventId(e.id)!.eventId, e]));
    expect(byRaw.get('ev-cinema')).toMatchObject({ member_ids: ['nora', 'felix'], members: [{ id: 'felix', name: 'Felix' }] });
    expect(byRaw.get('ev-nora-only')).toMatchObject({ member_ids: ['nora'], members: [] });
    expect(body.calendar_members).toEqual(['morgan', 'jamie', 'felix']);
    expect(body.calendar_members).not.toContain('nora');
  });

  it('writes one member to their own calendar', async () => {
    const as = await signedInRequest();
    const ev = await as.json<CalendarEventView>(await as.post('/api/calendar/events', { ...base, title: 'Piano', member_ids: ['felix'] }));
    expect(calendarOf(ev.id)).toBe('mock-felix');
    expect(ev.members.map((m) => m.id)).toEqual(['felix']);
  });

  it('writes several people, or nobody, to the family calendar with their tags', async () => {
    const as = await signedInRequest();
    const two = await as.json<CalendarEventView>(await as.post('/api/calendar/events', { ...base, title: 'Pair', member_ids: ['morgan', 'jamie'] }));
    expect(calendarOf(two.id)).toBe(FAMILY);
    expect(two.members.map((m) => m.id)).toEqual(['morgan', 'jamie']);
    const none = await as.json<CalendarEventView>(await as.post('/api/calendar/events', { ...base, title: 'Family', member_ids: [] }));
    expect(calendarOf(none.id)).toBe(FAMILY);
    expect(none.members).toEqual([]);
  });

  it('keeps a member without a calendar on an event they are already on, but cannot add one', async () => {
    const as = await signedInRequest();
    // Soccer is Nora's (no calendar): a title change keeps her on it
    const kept = await as.patch(`/api/calendar/events/${eid('ev-soccer')}?scope=all`, { title: 'Soccer (kept)', member_ids: ['nora'] });
    expect(kept.status).toBe(200);
    // adding Nora to someone else's event is refused
    const added = await as.patch(`/api/calendar/events/${eid('ev-dropoff-mon', 'mock-morgan')}?scope=all`, { member_ids: ['morgan', 'nora'] });
    expect(added.status).toBe(400);
  });

  it('a PATCH that changes the members moves the event to the calendar they now belong to', async () => {
    const as = await signedInRequest();
    // Jamie's gym (her calendar) gets Morgan as well: several people, so it moves to the family calendar
    const moved = await as.patch(`/api/calendar/events/${eid('ev-gym-tue', 'mock-jamie')}?scope=all`, { member_ids: ['jamie', 'morgan'] });
    expect(moved.status).toBe(200);
    const after = await as.json<CalendarEventView>(moved);
    expect(calendarOf(after.id)).toBe(FAMILY);
    expect(after.members.map((m) => m.id)).toEqual(['jamie', 'morgan']);

    // the same event on the week once, not twice
    const week = await as.json<CalendarEventsResponse>(await as.get(range('2026-10-13', '2026-10-13')));
    expect(week.events.filter((e) => decodeEventId(e.id)!.eventId === 'ev-gym-tue')).toHaveLength(1);

    // and back to Felix alone: onto Felix's calendar
    const felix = await as.json<CalendarEventView>(await as.patch(`/api/calendar/events/${after.id}?scope=all`, { member_ids: ['felix'] }));
    expect(calendarOf(felix.id)).toBe('mock-felix');
  });

  it('a title-only PATCH leaves the event on its calendar', async () => {
    const as = await signedInRequest();
    const res = await as.patch(`/api/calendar/events/${eid('ev-gym-tue', 'mock-jamie')}?scope=all`, { title: 'Gym (early)' });
    expect(calendarOf((await as.json<CalendarEventView>(res)).id)).toBe('mock-jamie');
  });
});

describe('"Who\'s adding?" on an event', () => {
  const event = { title: 'Dentist', all_day: false, start: '2026-10-27T09:00:00-04:00', end: '2026-10-27T09:30:00-04:00', member_ids: ['morgan'] };

  it('a frame records the member named at its screen, else the frame itself', async () => {
    const kiosk = await frameSignedIn('Kitchen frame');
    const named = await kiosk.json<CalendarEventView>(await kiosk.post('/api/calendar/events', { ...event, added_by: 'jamie' }));
    expect(named).toMatchObject({ created_by: 'jamie' });
    const unnamed = await kiosk.json<CalendarEventView>(await kiosk.post('/api/calendar/events', event));
    expect(unnamed).toMatchObject({ created_by: 'Kitchen frame' });
  });

  it('a phone records its own member whatever added_by says', async () => {
    const as = await signedInRequest('jamie');
    const ev = await as.json<CalendarEventView>(await as.post('/api/calendar/events', { ...event, added_by: 'morgan' }));
    expect(ev).toMatchObject({ created_by: 'jamie' });
  });
});
