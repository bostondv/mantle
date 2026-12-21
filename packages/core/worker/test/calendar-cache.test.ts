import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import type { HouseholdConfig } from '@fd/shared';
import { CachedCalendarProvider } from '../src/calendar/cache.ts';
import { decodeEventId } from '../src/calendar/ids.ts';
import { syncCalendar, syncCalendarCache } from '../src/calendar/sync.ts';
import { getDb } from '../src/db/index.ts';
import { calCacheEvents, calSyncState } from '../src/db/schema.ts';
import { clearAccount } from '../src/google/store.ts';
import { GoogleCalendarProvider, type GEvent } from '../src/providers/google-calendar.ts';
import type { Clock } from '../src/providers/types.ts';
import { connectAccount, empty, env, json, resetGoogle, stubGoogle, type Route, type Seen } from './google-fake.ts';

/**
 * The calendar read cache against a fake Google calendar (stubbed fetch): a change log behind sync tokens, paging, 410
 * for an expired token, and the write endpoints. Fixed Mon 2026-10-12 15:20 Toronto; the window is 2026-09-12..2027-02-09.
 */

const TZ = 'America/Toronto';
const BASE_NOW = Date.UTC(2026, 9, 12, 19, 20);
const now = { at: BASE_NOW };
const clock: Clock = { now: () => now.at, timezone: TZ, fixed: false };

const MORGAN_CAL = 'morgan-cal@example.com';
const JAMIE_CAL = 'jamie-cal';
const WINDOW_FROM = '2026-09-12';
const WINDOW_TO = '2027-02-09';

const house = (over: Partial<HouseholdConfig> = {}): HouseholdConfig => ({
  name: 'Home',
  timezone: TZ,
  primaryMember: 'morgan',
  location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
  groceryList: '',
  members: [],
  ...over,
});
/** The family calendar (primary), Morgan's calendar (his connection) and Jamie's (her own connection). */
const HOUSE = house({
  members: [
    { id: 'morgan', name: 'Morgan', color: '#3D74F2', calendar: MORGAN_CAL },
    { id: 'jamie', name: 'Jamie', color: '#E2508F', calendar: JAMIE_CAL, calendarOwner: 'jamie' },
    { id: 'nora', name: 'Nora', color: '#1FA36E' },
  ],
});

const db = getDb(env.DB);

/** A fake calendar: events by id, a change log behind the sync token, paging, and a one-shot expired token. */
class FakeCalendar {
  items = new Map<string, GEvent | { id: string; status: 'cancelled' }>();
  pageSize = 250;
  /** the next incremental list answers 410 Gone */
  expire = false;
  private seq = 0;
  private log: { seq: number; id: string }[] = [];
  nextId = 1;

  put(ev: GEvent) {
    this.items.set(ev.id, ev);
    this.log.push({ seq: ++this.seq, id: ev.id });
  }
  cancel(id: string) {
    this.items.set(id, { id, status: 'cancelled' });
    this.log.push({ seq: ++this.seq, id });
  }
  get token() {
    return `s${this.seq}`;
  }

  list(s: Seen): Response {
    const p = s.url.searchParams;
    let out: GEvent[];
    const syncToken = p.get('syncToken');
    if (syncToken) {
      if (this.expire) {
        this.expire = false;
        return json({ error: { code: 410 } }, 410);
      }
      const since = Number(syncToken.slice(1));
      const ids = [...new Set(this.log.filter((l) => l.seq > since).map((l) => l.id))];
      out = ids.map((id) => this.items.get(id) as GEvent);
    } else {
      const lo = Date.parse(p.get('timeMin')!);
      const hi = Date.parse(p.get('timeMax')!);
      out = [...this.items.values()].filter((e): e is GEvent => !('status' in e)).filter((e) => {
        const s0 = Date.parse(e.start!.dateTime ?? `${e.start!.date}T00:00:00-04:00`);
        const e0 = Date.parse(e.end!.dateTime ?? `${e.end!.date}T00:00:00-04:00`);
        return e0 > lo && s0 < hi;
      });
    }
    const start = Number(p.get('pageToken')?.slice(1) ?? 0);
    const more = start + this.pageSize < out.length;
    return json({
      items: out.slice(start, start + this.pageSize),
      ...(more ? { nextPageToken: `p${start + this.pageSize}` } : { nextSyncToken: this.token }),
    });
  }
}

/** The Google routes over a set of fake calendars (created on first use). */
function googleRoute(cals: Map<string, FakeCalendar>): Route {
  return (s) => {
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(s.url.pathname);
    if (!m) return undefined;
    const calId = decodeURIComponent(m[1]!);
    if (!cals.has(calId)) cals.set(calId, new FakeCalendar());
    const cal = cals.get(calId)!;
    const id = m[2] ? decodeURIComponent(m[2]) : undefined;
    const current = id ? (cal.items.get(id) as GEvent | undefined) : undefined;
    if (!id) {
      if (s.method === 'GET') return cal.list(s);
      if (s.method === 'POST') {
        const body = JSON.parse(s.text) as Partial<GEvent>;
        const ev = { id: `new${cal.nextId++}`, iCalUID: `ical-new${cal.nextId}`, ...body } as GEvent;
        cal.put(ev);
        return json(ev);
      }
    }
    if (s.method === 'GET') return current ? json(current) : json({ error: { code: 404 } }, 404);
    if (s.method === 'PATCH' && current) {
      const merged = { ...current, ...(JSON.parse(s.text) as Partial<GEvent>) } as GEvent;
      cal.put(merged);
      return json(merged);
    }
    if (s.method === 'DELETE' && current) {
      cal.cancel(id!);
      return empty(204);
    }
    return undefined;
  };
}

const timed = (id: string, summary: string, start: string, end: string, extra: Partial<GEvent> = {}): GEvent => ({
  id,
  summary,
  start: { dateTime: start },
  end: { dateTime: end },
  ...extra,
});
const allDay = (id: string, summary: string, start: string, end: string): GEvent => ({ id, summary, start: { date: start }, end: { date: end } });

/** The Google list calls made (events.list, not a single event). */
const lists = (g: { api: () => Seen[] }) => g.api().filter((c) => c.method === 'GET' && c.url.pathname.endsWith('/events'));
const callsTo = (g: { api: () => Seen[] }, cal: string) => g.api().filter((c) => c.url.pathname.includes(`/calendars/${cal}/`));

const rowsOf = (calendarId: string) =>
  db.select().from(calCacheEvents).where(eq(calCacheEvents.calendar_id, calendarId)).orderBy(asc(calCacheEvents.event_id)).all();
const stateOf = (calendarId: string) => db.select().from(calSyncState).where(eq(calSyncState.calendar_id, calendarId)).get();
const live = (h: HouseholdConfig = HOUSE) => new GoogleCalendarProvider(env, clock, h);
const cached = (bg: (t: Promise<unknown>) => void = () => {}, h: HouseholdConfig = HOUSE) =>
  new CachedCalendarProvider(live(h), db, env, clock, h, bg);

let cals: Map<string, FakeCalendar>;
let g: ReturnType<typeof stubGoogle>;

/** Routes Google to the fake calendars for the test. */
function fakeGoogle() {
  g = stubGoogle(googleRoute(cals));
  return g;
}

beforeEach(async () => {
  await db.delete(calCacheEvents);
  await db.delete(calSyncState);
  await resetGoogle();
  await connectAccount('family@example.com', 'refresh-1', 'morgan');
  await connectAccount('jamie@example.com', 'refresh-jamie', 'jamie');
  now.at = BASE_NOW;
  cals = new Map();
});
afterEach(() => vi.restoreAllMocks());

describe('full sync', () => {
  it('stores every instance with its days in the house zone, including all-day ends and the DST change', async () => {
    cals.set('primary', new FakeCalendar());
    const fam = cals.get('primary')!;
    fam.put(timed('dst', 'Late', '2026-10-31T23:30:00-04:00', '2026-11-01T01:30:00-05:00'));
    fam.put(allDay('thanks', 'Thanksgiving', '2026-10-12', '2026-10-13'));
    fam.put(allDay('camp', 'Camp', '2026-11-01', '2026-11-03'));
    fam.put(timed('midnight', 'Snack', '2026-10-20T20:00:00-04:00', '2026-10-21T00:00:00-04:00'));
    fam.put(timed('piano_1', 'Piano', '2026-11-01T00:30:00-04:00', '2026-11-01T01:30:00-04:00', { recurringEventId: 'piano' }));
    fakeGoogle();

    await syncCalendar(env, db, HOUSE, 'primary', clock);

    const rows = await rowsOf('primary');
    expect(rows.map((r) => [r.event_id, r.start_day, r.end_day])).toEqual([
      ['camp', '2026-11-01', '2026-11-02'],
      ['dst', '2026-10-31', '2026-11-01'],
      ['midnight', '2026-10-20', '2026-10-20'],
      ['piano_1', '2026-11-01', '2026-11-01'],
      ['thanks', '2026-10-12', '2026-10-12'],
    ]);
    expect(rows.find((r) => r.event_id === 'piano_1')!.data).toMatchObject({ id: 'piano@2026-11-01', series_id: 'piano' });
  });

  it('asks for the window (today-30 to today+120) and saves the token from the last page', async () => {
    cals.set('primary', new FakeCalendar());
    cals.get('primary')!.pageSize = 2;
    for (const id of ['a', 'b', 'c']) cals.get('primary')!.put(allDay(id, id, '2026-10-12', '2026-10-13'));
    fakeGoogle();

    await syncCalendar(env, db, HOUSE, 'primary', clock);

    const calls = lists(g);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.get('timeMin')).toBe('2026-09-12T00:00:00-04:00');
    expect(calls[0]!.url.searchParams.get('timeMax')).toBe('2027-02-10T00:00:00-05:00');
    expect(calls[0]!.url.searchParams.has('syncToken')).toBe(false);
    expect(calls[1]!.url.searchParams.get('pageToken')).toBe('p2');
    expect(await rowsOf('primary')).toHaveLength(3);

    const state = await stateOf('primary');
    expect(state).toMatchObject({ sync_token: cals.get('primary')!.token, window_from: WINDOW_FROM, window_to: WINDOW_TO, synced_at: BASE_NOW, error: null, owner_member: 'morgan' });
  });
});

describe('incremental sync', () => {
  it('applies changes and cancellations, and drops what falls outside the window', async () => {
    cals.set('primary', new FakeCalendar());
    const fam = cals.get('primary')!;
    fam.put(allDay('camp', 'Camp', '2026-11-01', '2026-11-03'));
    fam.put(timed('midnight', 'Snack', '2026-10-20T20:00:00-04:00', '2026-10-21T00:00:00-04:00'));
    fakeGoogle();
    await syncCalendar(env, db, HOUSE, 'primary', clock);
    const before = (await stateOf('primary'))!.sync_token!;

    fam.put({ ...fam.items.get('midnight') as GEvent, summary: 'Midnight snack' });
    fam.cancel('camp');
    fam.put(timed('soccer', 'Soccer', '2026-10-14T16:30:00-04:00', '2026-10-14T18:00:00-04:00'));
    fam.put(timed('far', 'Far away', '2027-05-03T10:00:00-04:00', '2027-05-03T11:00:00-04:00'));
    now.at = BASE_NOW + 3_600_000;
    g.seen.length = 0;
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    const [call] = lists(g);
    expect(call!.url.searchParams.get('syncToken')).toBe(before);
    expect(call!.url.searchParams.has('timeMin')).toBe(false);

    const rows = await rowsOf('primary');
    expect(rows.map((r) => r.event_id)).toEqual(['midnight', 'soccer']);
    expect(rows.find((r) => r.event_id === 'midnight')!.data).toMatchObject({ title: 'Midnight snack' });
    expect(await stateOf('primary')).toMatchObject({ sync_token: fam.token, synced_at: BASE_NOW + 3_600_000 });
  });

  it('answers 410 Gone with a full resync in the same pass', async () => {
    cals.set('primary', new FakeCalendar());
    const fam = cals.get('primary')!;
    fam.put(allDay('thanks', 'Thanksgiving', '2026-10-12', '2026-10-13'));
    fam.put(allDay('gone', 'Gone soon', '2026-10-13', '2026-10-14'));
    fakeGoogle();
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    fam.items.delete('gone'); // removed without a tombstone: only a full list shows it
    fam.expire = true;
    g.seen.length = 0;
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    const calls = lists(g);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.has('syncToken')).toBe(true);
    expect(calls[1]!.url.searchParams.has('syncToken')).toBe(false);
    expect(calls[1]!.url.searchParams.get('timeMin')).toBe('2026-09-12T00:00:00-04:00');
    expect((await rowsOf('primary')).map((r) => r.event_id)).toEqual(['thanks']);
    expect((await stateOf('primary'))!.error).toBeNull();
  });

  it('a cancellation of an event the cache does not hold falls back to a full sync', async () => {
    cals.set('primary', new FakeCalendar());
    cals.get('primary')!.put(allDay('thanks', 'Thanksgiving', '2026-10-12', '2026-10-13'));
    fakeGoogle();
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    cals.get('primary')!.cancel('never-seen');
    g.seen.length = 0;
    await syncCalendar(env, db, HOUSE, 'primary', clock);
    const calls = lists(g);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.url.searchParams.has('timeMin')).toBe(true);
  });
});

describe('window and errors', () => {
  it('re-syncs in full when the window has moved on a day', async () => {
    cals.set('primary', new FakeCalendar());
    cals.get('primary')!.put(allDay('thanks', 'Thanksgiving', '2026-10-12', '2026-10-13'));
    fakeGoogle();
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    now.at = BASE_NOW + 2 * 86_400_000;
    g.seen.length = 0;
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    const [call] = lists(g);
    expect(call!.url.searchParams.get('timeMin')).toBe('2026-09-14T00:00:00-04:00');
    expect(call!.url.searchParams.has('syncToken')).toBe(false);
    expect((await stateOf('primary'))!.window_from).toBe('2026-09-14');
  });

  it('records the error for a calendar whose owner is not connected, and keeps its last good sync', async () => {
    cals.set('primary', new FakeCalendar());
    cals.set(JAMIE_CAL, new FakeCalendar());
    cals.get(JAMIE_CAL)!.put(allDay('a1', 'Jamie thing', '2026-10-13', '2026-10-14'));
    fakeGoogle();
    await syncCalendarCache(env, db, HOUSE, clock);
    expect(await stateOf(JAMIE_CAL)).toMatchObject({ error: null, owner_member: 'jamie', synced_at: BASE_NOW });

    await clearAccount(env.CACHE, 'jamie');
    now.at = BASE_NOW + 3_600_000;
    g.seen.length = 0;
    await syncCalendarCache(env, db, HOUSE, clock);

    expect(await stateOf(JAMIE_CAL)).toMatchObject({ error: 'not connected', owner_member: 'jamie', synced_at: BASE_NOW });
    expect(callsTo(g, JAMIE_CAL)).toHaveLength(0);
    // the other calendars still synced in the same run
    expect(await stateOf('primary')).toMatchObject({ error: null, synced_at: BASE_NOW + 3_600_000 });
    expect(await stateOf(MORGAN_CAL)).toMatchObject({ error: null, synced_at: BASE_NOW + 3_600_000 });
  });
});

describe('reads from the cache', () => {
  /** Family, Morgan's and Jamie's calendars with a shared dinner, a repeat, an owner's event and a joint copy. */
  function populate() {
    cals.set('primary', new FakeCalendar());
    cals.set(MORGAN_CAL, new FakeCalendar());
    cals.set(JAMIE_CAL, new FakeCalendar());
    const fam = cals.get('primary')!;
    fam.put({ ...allDay('fam1', 'Family thing', '2026-10-12', '2026-10-13'), extendedProperties: { private: { fd_members: 'jamie,nora' } } });
    fam.put(timed('shared', 'Shared dinner', '2026-10-12T18:00:00-04:00', '2026-10-12T19:00:00-04:00', { iCalUID: 'shared@x' }));
    const bos = cals.get(MORGAN_CAL)!;
    bos.put(timed('b1', 'Morgan run', '2026-10-12T07:00:00-04:00', '2026-10-12T07:30:00-04:00'));
    bos.put(timed('shared-copy', 'Shared dinner', '2026-10-12T18:00:00-04:00', '2026-10-12T19:00:00-04:00', { iCalUID: 'shared@x', extendedProperties: { private: { fd_members: 'morgan' } } }));
    bos.put(timed('run_1', 'Run', '2026-10-13T07:00:00-04:00', '2026-10-13T07:30:00-04:00', { recurringEventId: 'run' }));
    bos.put(timed('run_2', 'Run', '2026-10-14T07:00:00-04:00', '2026-10-14T07:30:00-04:00', { recurringEventId: 'run' }));
    const jamie = cals.get(JAMIE_CAL)!;
    jamie.put(timed('a1', 'Jamie thing', '2026-10-13T12:00:00-04:00', '2026-10-13T13:00:00-04:00', { extendedProperties: { private: { fd_members: 'nora' } } }));
    jamie.put(timed('joint', 'Joint', '2026-10-15T10:00:00-04:00', '2026-10-15T11:00:00-04:00', { iCalUID: 'joint@x' }));
    fakeGoogle();
  }

  it('serves the same events, members and dedupe as a live read, without calling Google for events', async () => {
    populate();
    await syncCalendarCache(env, db, HOUSE, clock);

    const before = lists(g).length;
    const fromCache = await cached().listRange('2026-10-12', '2026-10-18');
    expect(lists(g)).toHaveLength(before);
    const fromGoogle = await live().listRange('2026-10-12', '2026-10-18');

    expect(fromCache.events).toEqual(fromGoogle.events);
    expect(fromCache.warnings).toEqual([]);
    expect(fromCache.events.find((e) => e.title === 'Shared dinner')!.member_ids).toEqual(['morgan']);
    expect(fromCache.events.find((e) => e.title === 'Jamie thing')!.member_ids).toEqual(['jamie']);
    expect(fromCache.events.find((e) => e.title === 'Family thing')!.member_ids).toEqual(['jamie', 'nora']);
    expect(fromCache.events.filter((e) => e.title === 'Run').map((e) => e.series_id)).toHaveLength(2);
    expect(fromCache.cached_at).toBe(BASE_NOW);
  });

  it('shows the family calendar from its last good rows when its connection is gone, with a reconnect warning', async () => {
    populate();
    await syncCalendarCache(env, db, HOUSE, clock);
    await clearAccount(env.CACHE, 'morgan');
    now.at = BASE_NOW + 3_600_000;
    await syncCalendarCache(env, db, HOUSE, clock);

    const range = await cached().listRange('2026-10-12', '2026-10-18');
    expect(range.events.map((e) => e.title)).toContain('Family thing');
    expect(range.warnings).toContainEqual({ calendar_member: null, family: true, cached_at: BASE_NOW, message: 'Google needs reconnecting' });
    expect(range.cached_at).toBe(BASE_NOW);
  });

  it('shows a member calendar whose last sync failed from its rows, with a warning', async () => {
    populate();
    await syncCalendarCache(env, db, HOUSE, clock);
    await clearAccount(env.CACHE, 'jamie');
    now.at = BASE_NOW + 3_600_000;
    await syncCalendarCache(env, db, HOUSE, clock);

    const range = await cached().listRange('2026-10-13', '2026-10-13');
    expect(range.events.map((e) => e.title)).toContain('Jamie thing');
    expect(range.warnings).toEqual([{ calendar_member: 'jamie', message: "Couldn't load Jamie's calendar" }]);
    expect(range.cached_at).toBe(BASE_NOW);
  });

  it('reports the oldest sync among the calendars it used', async () => {
    populate();
    await syncCalendarCache(env, db, HOUSE, clock);
    now.at = BASE_NOW + 3_600_000;
    await syncCalendar(env, db, HOUSE, 'primary', clock);

    const range = await cached().listRange('2026-10-12', '2026-10-12');
    expect(range.cached_at).toBe(BASE_NOW);
  });

  it('reads a range outside the window live, for every calendar', async () => {
    populate();
    await syncCalendarCache(env, db, HOUSE, clock);

    const before = lists(g).length;
    const range = await cached().listRange('2027-03-01', '2027-03-02');
    expect(lists(g)).toHaveLength(before + 3);
    expect(lists(g).slice(before).every((c) => c.url.searchParams.get('timeMin') === '2027-03-01T00:00:00-05:00')).toBe(true);
    expect(range.cached_at).toBe(now.at);

    // a range that starts before the window is live too
    await cached().listRange('2026-09-01', '2026-09-02');
    expect(lists(g)).toHaveLength(before + 6);
  });

  it('reads a calendar that has never synced live, and starts its first sync in the background', async () => {
    populate();
    const tasks: Promise<unknown>[] = [];
    const range = await cached((t) => tasks.push(t)).listRange('2026-10-12', '2026-10-12');
    expect(range.events.map((e) => e.title).sort()).toEqual(['Family thing', 'Morgan run', 'Shared dinner']);
    expect(tasks).toHaveLength(3);

    await Promise.all(tasks);
    expect(await stateOf('primary')).toMatchObject({ error: null });
    expect(await stateOf(JAMIE_CAL)).toMatchObject({ error: null });

    const before = lists(g).length;
    await cached().listRange('2026-10-12', '2026-10-12');
    expect(lists(g)).toHaveLength(before);
  });
});

describe('writes update the cache', () => {
  const dentist = {
    title: 'Dentist',
    start: '2026-10-13T09:00:00-04:00',
    end: '2026-10-13T10:00:00-04:00',
    all_day: false,
    member_ids: ['morgan'],
    added_by: 'morgan',
  };

  it('a new, changed and removed event shows at once, without a Google list call', async () => {
    cals.set('primary', new FakeCalendar());
    cals.set(MORGAN_CAL, new FakeCalendar());
    fakeGoogle();
    await syncCalendarCache(env, db, HOUSE, clock);
    const w = cached(() => {}, HOUSE);

    const ev = await w.create(dentist);
    expect(decodeEventId(ev.id)!.calendarId).toBe(MORGAN_CAL);
    const before = lists(g).length;
    expect((await w.listRange('2026-10-13', '2026-10-13')).events.map((e) => e.title)).toEqual(['Dentist']);
    expect(lists(g)).toHaveLength(before);
    expect(await rowsOf(MORGAN_CAL)).toHaveLength(1);

    await w.update(ev.id, { title: 'Dentist (moved)' });
    expect((await w.listRange('2026-10-13', '2026-10-13')).events.map((e) => e.title)).toEqual(['Dentist (moved)']);

    expect(await w.remove(ev.id)).toBe(true);
    expect((await w.listRange('2026-10-13', '2026-10-13')).events).toEqual([]);
    expect(await rowsOf(MORGAN_CAL)).toHaveLength(0);
    expect(lists(g)).toHaveLength(before);
  });

  it('an event that is gone in Google leaves the cache when a write finds it so', async () => {
    cals.set('primary', new FakeCalendar());
    cals.set(MORGAN_CAL, new FakeCalendar());
    fakeGoogle();
    await syncCalendarCache(env, db, HOUSE, clock);
    const w = cached(() => {}, HOUSE);

    const ev = await w.create(dentist);
    cals.get(MORGAN_CAL)!.items.delete('new1'); // removed in Google with no tombstone
    expect(await w.update(ev.id, { title: 'Too late' })).toBeNull();
    expect(await rowsOf(MORGAN_CAL)).toHaveLength(0);
  });

  it('a repeating event drops its calendar token, so reads go live until the next pass re-expands it', async () => {
    cals.set('primary', new FakeCalendar());
    cals.set(MORGAN_CAL, new FakeCalendar());
    fakeGoogle();
    await syncCalendarCache(env, db, HOUSE, clock);
    const w = cached(() => {}, HOUSE);

    await w.create({ ...dentist, title: 'Run', rrule: 'FREQ=WEEKLY' });
    expect((await stateOf(MORGAN_CAL))!.sync_token).toBeNull();

    const before = lists(g).length;
    expect((await w.listRange('2026-10-13', '2026-10-13')).events.map((e) => e.title)).toEqual(['Run']);
    // only Morgan's calendar is read live; the others stay on their rows
    expect(lists(g)).toHaveLength(before + 1);

    g.seen.length = 0;
    await syncCalendar(env, db, HOUSE, MORGAN_CAL, clock);
    const [call] = lists(g);
    expect(call!.url.searchParams.get('timeMin')).toBe('2026-09-12T00:00:00-04:00');
    expect((await stateOf(MORGAN_CAL))!.sync_token).toBe(cals.get(MORGAN_CAL)!.token);
  });
});
