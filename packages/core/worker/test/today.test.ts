import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TodayResponse } from '@fd/shared';
import calendarFixture from '../../../../fixtures/calendar.json';
import photosFixture from '../../../../fixtures/photos.json';
import { decodeEventId } from '../src/calendar/ids.ts';
import { dinnerDayOf } from '../src/today/build.ts';
import { getDb } from '../src/db/index.ts';
import { albums, mockCalendarEvents, photos } from '../src/db/schema.ts';
import { seedFixtureChores } from './chores-seed.ts';
import { anonRequest, env, signedInRequest } from './helpers.ts';
import { seedMeals } from './meals-seed.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';
import { loadExampleHousehold } from './household.ts';

beforeAll(async () => {
  const db = getDb(env.DB);
  for (const e of calendarFixture.events) await db.insert(mockCalendarEvents).values({ ...e, updated_at: 0 });
  await seedFixtureChores();
  await seedMeals();
  const ms = (s: string) => Date.parse(s);
  for (const a of photosFixture.albums) await db.insert(albums).values({ ...a, created_at: ms(a.created_at) });
  for (const p of photosFixture.photos) {
    const { label: _label, ...row } = p;
    await db.insert(photos).values({ ...row, taken_at: ms(p.taken_at), created_at: ms(p.created_at) });
  }
});

describe('dinnerDayOf', () => {
  const tz = 'America/Toronto';
  it("shows tonight's dinner until 8 PM, then tomorrow's", () => {
    expect(dinnerDayOf(Date.parse('2026-10-12T19:59:00-04:00'), tz)).toBe('2026-10-12');
    expect(dinnerDayOf(Date.parse('2026-10-12T20:00:00-04:00'), tz)).toBe('2026-10-13');
    expect(dinnerDayOf(Date.parse('2026-10-12T23:59:00-04:00'), tz)).toBe('2026-10-13');
    expect(dinnerDayOf(Date.parse('2026-10-13T00:30:00-04:00'), tz)).toBe('2026-10-13');
  });
});

describe('GET /api/today', () => {
  it('needs a session', async () => {
    expect((await anonRequest('/api/today')).status).toBe(401);
  });

  it('returns the whole Today read model for Mon 2026-10-12', async () => {
    const as = await signedInRequest();
    const res = await as.get('/api/today');
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeTruthy();
    const body = await as.json<TodayResponse>(res);
    expect(body.date).toBe('2026-10-12');

    // agenda: all-day first, then timed in order, with member colours
    expect(body.events.length).toBeGreaterThan(3);
    const firstTimed = body.events.findIndex((e) => !e.all_day);
    expect(body.events.slice(0, firstTimed).every((e) => e.all_day)).toBe(true);
    const timed = body.events.filter((e) => !e.all_day).map((e) => e.start);
    expect(timed).toEqual([...timed].sort());
    expect(timed.every((s) => s.startsWith('2026-10-12'))).toBe(true);
    // ids are encoded with their calendar (calendar/ids.ts), so compare the decoded event id
    const soccer = body.events.find((e) => decodeEventId(e.id)?.eventId === 'ev-soccer@2026-10-12');
    expect(soccer?.members).toEqual([]); // Nora has no calendar: the family's
    expect(body.events.flatMap((e) => e.members.map((m) => m.id))).not.toContain('nora');
    expect(body.tomorrow.every((e) => (e.all_day ? e.start <= '2026-10-13' && e.end > '2026-10-13' : e.start.startsWith('2026-10-13')))).toBe(true);

    // weather: current plus the next six hours after 15:20
    expect(body.weather?.current.condition).toBe('partly');
    expect(body.weather?.hours).toHaveLength(6);
    expect(body.weather?.hours[0]?.time).toBe('2026-10-12T16:00:00-04:00');

    // chores progress per member
    expect(body.chores.members.length).toBeGreaterThan(0);
    for (const m of body.chores.members) {
      expect(m.done).toBeLessThanOrEqual(m.total);
      expect(m.color).toMatch(/^#/);
    }
    expect(body.chores.members.find((m) => m.id === 'nora')?.balance).toEqual(expect.any(Number));

    // dinner and the photo memory
    expect(body.tonight.entry).toMatchObject({ date: '2026-10-12', meal: 'dinner', recipe_id: 'rcp-fajitas' });
    expect(body.tonight).toMatchObject({ day: 'today', event: true, with: 'Grandma', collapsed: false });
    expect(body.tonight.at).toBe(Date.parse('2026-10-12T18:30:00-04:00'));
    expect(body.tonight.start_by).toBe(Date.parse('2026-10-12T18:30:00-04:00') - body.tonight.entry!.total_minutes! * 60_000);

    // the Now card: the piano lesson (a place, 25 min away), with the rain and the marinade as heads-up lines
    expect(body.now).toMatchObject({ kind: 'leave', label: 'Now', title: 'Piano lesson', who: { names: 'Felix' }, count: { at: Date.parse('2026-10-12T15:45:00-04:00'), note: 'Bring theory book' } });
    expect(body.now.lines.map((l) => l.tone)).toEqual(['prep', 'rain']);
    // ... and the timeline leaves it out, while the dinner event stays as a plain event
    expect(body.events.map((e) => e.title)).not.toContain('Piano lesson');
    expect(body.events.map((e) => e.title)).toContain('Dinner with Grandma');
    expect(body.weather?.day_hours[0]?.time).toBe('2026-10-12T15:00:00-04:00');
    expect(body.on_this_day).toMatchObject({ year: 2025, fallback: false });
    expect(body.on_this_day?.photo.url).toContain('/api/photos/file/display/');
  });

  it('answers 304 to a matching If-None-Match', async () => {
    const as = await signedInRequest();
    const etag = (await as.get('/api/today')).headers.get('etag')!;
    const res = await as.get('/api/today', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(etag);
  });
});

describe('birthdays on Today', () => {
  beforeEach(loadExampleHousehold);

  it('has none in the window with the example household (Morgan and Nora are both 8 days out)', async () => {
    const as = await signedInRequest('morgan');
    const body = await as.json<TodayResponse>(await as.get('/api/today'));
    expect(body.birthdays).toEqual([]);
  });

  it("lists today and the next 7 days soonest first, puts them on the agenda, and leaves the Now card alone", async () => {
    const as = await signedInRequest('morgan');
    expect((await as.patch('/api/household/members/jamie', { birthday: '1987-10-12' })).status).toBe(200);
    expect((await as.patch('/api/household/members/felix', { birthday: '2025-10-13' })).status).toBe(200);
    expect((await as.patch('/api/household/members/morgan', { birthday: '1984-10-19' })).status).toBe(200);
    const body = await as.json<TodayResponse>(await as.get('/api/today'));
    expect(body.birthdays).toEqual([
      { member_id: 'jamie', name: 'Jamie', color: '#E2508F', date: '2026-10-12', days_until: 0, age: 39 },
      { member_id: 'felix', name: 'Felix', color: '#F0A01A', date: '2026-10-13', days_until: 1, age: 1 },
      { member_id: 'morgan', name: 'Morgan', color: '#3D74F2', date: '2026-10-19', days_until: 7, age: 42 },
    ]);
    // today's birthday is an all-day agenda item, ahead of the timed ones
    const today = body.events.find((e) => e.title === "Jamie's birthday");
    expect(today).toMatchObject({ all_day: true, kind: 'birthday', age: 39, start: '2026-10-12' });
    expect(body.events.findIndex((e) => e.title === "Jamie's birthday")).toBeLessThan(body.events.findIndex((e) => !e.all_day));
    // tomorrow's birthday is on tomorrow's agenda
    expect(body.tomorrow.find((e) => e.title === "Felix's birthday")).toMatchObject({ all_day: true, age: 1, start: '2026-10-13' });
    // the Now card is picked from the calendar alone, as before
    expect(body.now).toMatchObject({ kind: 'leave', title: 'Piano lesson' });
    expect(body.events.map((e) => e.title)).not.toContain('Piano lesson');
  });
});

describe('dated to-dos on Today', () => {
  beforeEach(async () => {
    await loadExampleHousehold();
    await resetLists();
    await seedAppLists();
  });

  it('carries open overdue and due-today items, not tomorrow’s before the evening, ticked or shopping ones', async () => {
    const as = await signedInRequest('morgan');
    await as.post('/api/lists/weekend/items', { title: 'Tomorrow thing', due: '2026-10-13' });
    await as.patch('/api/lists/groceries/items/groceries-1', { due: '2026-10-12' });
    const body = await as.json<TodayResponse>(await as.get('/api/today'));
    // fixture: weekend-2 overdue (10-10), weekend-1 today; weekend-6 (10-10) is ticked; weekend-4 is 10-15
    expect(body.todos.map((t) => t.id)).toEqual(['weekend-2', 'weekend-1']);
    expect(body.todos[0]).toMatchObject({ list_title: 'Weekend to-dos', due: '2026-10-10' });
    await as.patch('/api/lists/weekend/items/weekend-1', { completed: true });
    expect((await as.json<TodayResponse>(await as.get('/api/today'))).todos.map((t) => t.id)).toEqual(['weekend-2']);
  });
});
