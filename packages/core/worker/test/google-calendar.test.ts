import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdConfig } from '@fd/shared';
import { decodeEventId, encodeEventId } from '../src/calendar/ids.ts';
import { GoogleApiError, seg } from '../src/google/api.ts';
import { GoogleCalendarProvider } from '../src/providers/google-calendar.ts';
import type { Clock } from '../src/providers/types.ts';
import { connectAccount, empty, env, json, resetGoogle, stubGoogle } from './google-fake.ts';

/** Fixed Mon 2026-10-12 15:20 Toronto, as the local app runs. */
const clock: Clock = { now: () => Date.UTC(2026, 9, 12, 19, 20), timezone: 'America/Toronto', fixed: true };
const CAL = '/calendar/v3/calendars/primary/events';
const MORGAN_CAL = 'morgan-cal@example.com';
const JAMIE_CAL = 'jamie-cal';

/** A household for the provider: the family calendar (primary unless given) and the members given. */
const house = (over: Partial<HouseholdConfig> = {}): HouseholdConfig => ({
  name: 'Home',
  timezone: 'America/Toronto',
  primaryMember: 'morgan',
  location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
  groceryList: '',
  members: [],
  ...over,
});
/** Morgan and Jamie have calendars; Nora does not. */
const withCalendars = house({
  members: [
    { id: 'morgan', name: 'Morgan', color: '#3D74F2', calendar: MORGAN_CAL },
    { id: 'jamie', name: 'Jamie', color: '#E2508F', calendar: JAMIE_CAL },
    { id: 'nora', name: 'Nora', color: '#1FA36E' },
  ],
});
const provider = (h: HouseholdConfig = house()) => new GoogleCalendarProvider(env, clock, h);
/** The calendar a request was made to (the segment after /calendars/). */
const calOf = (url: URL) => decodeURIComponent(url.pathname.split('/')[4]!);
/** The raw Google event id inside a client id. */
const rawOf = (id: string) => decodeEventId(id)!.eventId;
/** The events of a day range (listRange without its warnings). */
const listed = async (p: GoogleCalendarProvider, from: string, to: string) => (await p.listRange(from, to)).events;

beforeEach(async () => {
  await resetGoogle();
  await connectAccount();
});
afterEach(() => vi.restoreAllMocks());

describe('calendar listRange', () => {
  it('asks for expanded instances in house time between the day bounds', async () => {
    const g = stubGoogle(() => json({ items: [] }));
    await listed(provider(), '2026-10-12', '2026-10-13');

    const [call] = g.api();
    expect(call!.method).toBe('GET');
    expect(call!.url.pathname).toBe(CAL);
    expect(call!.headers.get('authorization')).toMatch(/^Bearer at\d+$/);
    const q = call!.url.searchParams;
    expect(q.get('timeMin')).toBe('2026-10-12T00:00:00-04:00');
    expect(q.get('timeMax')).toBe('2026-10-14T00:00:00-04:00');
    expect(q.get('singleEvents')).toBe('true');
    expect(q.get('orderBy')).toBe('startTime');
    expect(q.get('timeZone')).toBe('America/Toronto');
  });

  it('encodes a calendar id that is an email address', async () => {
    const g = stubGoogle(() => json({ items: [] }));
    await provider(house({ calendar: 'family@group.calendar.google.com' })).listRange('2026-10-12', '2026-10-12');
    expect(g.api()[0]!.url.pathname).toBe('/calendar/v3/calendars/family%40group.calendar.google.com/events');
  });

  it('maps a timed event to an ISO string with the house offset, members and notes', async () => {
    stubGoogle(() =>
      json({
        items: [
          {
            id: 'dentist1',
            summary: 'Dentist',
            location: '',
            description: 'Bring the card',
            start: { dateTime: '2026-10-12T15:30:00-04:00', timeZone: 'America/Toronto' },
            end: { dateTime: '2026-10-12T16:00:00-04:00', timeZone: 'America/Toronto' },
            extendedProperties: { private: { fd_members: 'morgan,jamie', fd_by: 'jamie' } },
          },
        ],
      }),
    );
    const [ev] = await listed(provider(), '2026-10-12', '2026-10-12');
    expect(ev).toEqual({
      id: encodeEventId('primary', 'dentist1'),
      calendar_id: 'primary',
      title: 'Dentist',
      start: '2026-10-12T15:30:00-04:00',
      end: '2026-10-12T16:00:00-04:00',
      all_day: false,
      member_ids: ['morgan', 'jamie'],
      location: null,
      notes: 'Bring the card',
      rrule: null,
      created_by: 'jamie',
    });
  });

  it('puts a UTC instant into house time', async () => {
    stubGoogle(() => json({ items: [{ id: 'utc1', summary: 'Call', start: { dateTime: '2026-10-12T19:30:00Z' }, end: { dateTime: '2026-10-12T20:00:00Z' } }] }));
    const [ev] = await listed(provider(), '2026-10-12', '2026-10-12');
    expect(ev).toMatchObject({ start: '2026-10-12T15:30:00-04:00', end: '2026-10-12T16:00:00-04:00' });
  });

  it('maps an all-day event with an exclusive end date and the whole family when untagged', async () => {
    stubGoogle(() => json({ items: [{ id: 'thanks', summary: 'Thanksgiving', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } }] }));
    const [ev] = await listed(provider(), '2026-10-12', '2026-10-12');
    expect(ev).toMatchObject({ id: encodeEventId('primary', 'thanks'), start: '2026-10-12', end: '2026-10-13', all_day: true, member_ids: [], created_by: null });
  });

  it('gives a recurring instance the series id and a day in house time', async () => {
    stubGoogle(() =>
      json({
        items: [
          {
            id: 'piano1_20261013T010000Z',
            recurringEventId: 'piano1',
            summary: 'Piano',
            start: { dateTime: '2026-10-12T21:00:00-04:00' },
            end: { dateTime: '2026-10-12T21:30:00-04:00' },
          },
        ],
      }),
    );
    const [ev] = await listed(provider(), '2026-10-12', '2026-10-12');
    // 21:00 Toronto is 01:00 UTC the next day; the occurrence day is still the 12th
    expect(ev).toMatchObject({
      id: encodeEventId('primary', 'piano1@2026-10-12'),
      series_id: encodeEventId('primary', 'piano1'),
      start: '2026-10-12T21:00:00-04:00',
      rrule: null,
    });
  });

  it('follows nextPageToken until the list is done', async () => {
    const g = stubGoogle((s) =>
      s.url.searchParams.get('pageToken') === 'page2'
        ? json({ items: [{ id: 'b', summary: 'B', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } }] })
        : json({ items: [{ id: 'a', summary: 'A', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } }], nextPageToken: 'page2' }),
    );
    const events = await listed(provider(), '2026-10-12', '2026-10-12');
    expect(events.map((e) => rawOf(e.id))).toEqual(['a', 'b']);
    const [first, second] = g.api();
    expect(first!.url.searchParams.has('pageToken')).toBe(false);
    expect(second!.url.searchParams.get('pageToken')).toBe('page2');
    expect(second!.url.searchParams.get('timeMin')).toBe(first!.url.searchParams.get('timeMin'));
  });

  it('drops cancelled instances', async () => {
    stubGoogle(() =>
      json({
        items: [
          { id: 'gone', status: 'cancelled', summary: 'Gone', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } },
          { id: 'kept', summary: 'Kept', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } },
        ],
      }),
    );
    expect((await listed(provider(), '2026-10-12', '2026-10-12')).map((e) => rawOf(e.id))).toEqual(['kept']);
  });

  it('refreshes the token and retries once after a 401', async () => {
    let n = 0;
    const g = stubGoogle(() => (++n === 1 ? json({ error: { code: 401 } }, 401) : json({ items: [] })));
    await listed(provider(), '2026-10-12', '2026-10-12');
    const calls = g.api();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.headers.get('authorization')).not.toBe(calls[0]!.headers.get('authorization'));
    expect(g.seen.filter((s) => s.url.pathname === '/token')).toHaveLength(2);
  });

  it('fails with the service and status only, not the body', async () => {
    stubGoogle(() => json({ error: { message: 'secret detail' } }, 500));
    const err = await listed(provider(), '2026-10-12', '2026-10-12').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleApiError);
    expect((err as Error).message).toBe('google calendar 500');
  });

  it('leaves out a member calendar that fails, with a warning, and returns the rest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubGoogle((s) => {
      const cal = calOf(s.url);
      if (cal === 'primary') return json({ items: [{ id: 'fam1', summary: 'Family thing', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } }] });
      if (cal === MORGAN_CAL) return json({ error: { code: 403, message: 'secret detail' } }, 403);
      if (cal === JAMIE_CAL) return json({ items: [{ id: 'a1', summary: 'Jamie thing', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } }] });
      return undefined;
    });
    const range = await provider(withCalendars).listRange('2026-10-12', '2026-10-12');
    expect(range.events.map((e) => e.title).sort()).toEqual(['Family thing', 'Jamie thing']);
    expect(range.warnings).toEqual([{ calendar_member: 'morgan', message: "Couldn't load Morgan's calendar" }]);
    expect(warn).toHaveBeenCalledWith('calendar: member calendar not loaded', 'morgan', 403);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret detail');
  });

  it('warns for a member calendar that is not found or fails in any other way', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const status of [404, 500]) {
      stubGoogle((s) => (calOf(s.url) === JAMIE_CAL ? json({}, status) : json({ items: [] })));
      const range = await provider(withCalendars).listRange('2026-10-12', '2026-10-12');
      expect(range.warnings).toEqual([{ calendar_member: 'jamie', message: "Couldn't load Jamie's calendar" }]);
    }
  });

  it('gives no warnings when every calendar loads', async () => {
    stubGoogle(() => json({ items: [] }));
    expect((await provider(withCalendars).listRange('2026-10-12', '2026-10-12')).warnings).toEqual([]);
  });

  it('fails the whole range when the family calendar fails', async () => {
    const g = stubGoogle((s) => (calOf(s.url) === 'primary' ? json({}, 500) : json({ items: [] })));
    const err = await provider(withCalendars).listRange('2026-10-12', '2026-10-12').catch((e: unknown) => e);
    // The range fails as soon as the family calendar does: let the member reads finish, or they land in the next test's stub.
    await vi.waitFor(() => expect(g.api().length).toBeGreaterThanOrEqual(3));
    expect(err).toBeInstanceOf(GoogleApiError);
    expect((err as Error).message).toBe('google calendar 500');
  });
});

describe('calendars: every calendar is read, and copies are merged', () => {
  it('reads the family calendar and each member calendar, attributing each event to its owner', async () => {
    const g = stubGoogle((s) => {
      const cal = calOf(s.url);
      if (cal === 'primary')
        return json({
          items: [
            { id: 'fam1', iCalUID: 'fam1@x', summary: 'Family thing', start: { date: '2026-10-12' }, end: { date: '2026-10-13' }, extendedProperties: { private: { fd_members: 'jamie,nora' } } },
            { id: 'shared', iCalUID: 'shared@x', summary: 'Shared dinner', start: { dateTime: '2026-10-12T18:00:00-04:00' }, end: { dateTime: '2026-10-12T19:00:00-04:00' } },
          ],
        });
      if (cal === MORGAN_CAL)
        return json({
          items: [
            { id: 'b1', summary: 'Morgan run', start: { dateTime: '2026-10-12T07:00:00-04:00' }, end: { dateTime: '2026-10-12T07:30:00-04:00' } },
            // the same dinner, also in Morgan's calendar: its iCalUID matches the family copy
            { id: 'shared-copy', iCalUID: 'shared@x', summary: 'Shared dinner', start: { dateTime: '2026-10-12T18:00:00-04:00' }, end: { dateTime: '2026-10-12T19:00:00-04:00' }, extendedProperties: { private: { fd_members: 'morgan' } } },
          ],
        });
      if (cal === JAMIE_CAL) return json({ items: [] });
      return undefined;
    });

    const events = await listed(provider(withCalendars), '2026-10-12', '2026-10-12');
    expect(g.api().map((c) => calOf(c.url)).sort()).toEqual([JAMIE_CAL, MORGAN_CAL, 'primary']);

    const byRaw = new Map(events.map((e) => [rawOf(e.id), e]));
    expect(events).toHaveLength(3);
    expect(byRaw.get('fam1')).toMatchObject({ calendar_id: 'primary', member_ids: ['jamie', 'nora'] });
    expect(byRaw.get('b1')).toMatchObject({ calendar_id: MORGAN_CAL, member_ids: ['morgan'] });
    // the dinner shows once, on its family copy, with the members of both copies
    expect(events.filter((e) => e.title === 'Shared dinner')).toEqual([
      expect.objectContaining({ id: encodeEventId('primary', 'shared'), calendar_id: 'primary', member_ids: ['morgan'] }),
    ]);
  });

  it('shows an event copied into two member calendars once, with both members on it', async () => {
    const copy = { iCalUID: 'joint@x', summary: 'Joint', start: { dateTime: '2026-10-13T10:00:00-04:00' }, end: { dateTime: '2026-10-13T11:00:00-04:00' } };
    stubGoogle((s) => {
      const cal = calOf(s.url);
      if (cal === 'primary') return json({ items: [] });
      if (cal === MORGAN_CAL) return json({ items: [{ id: 'j1', ...copy }] });
      if (cal === JAMIE_CAL) return json({ items: [{ id: 'j2', ...copy }] });
      return undefined;
    });
    const events = await listed(provider(withCalendars), '2026-10-13', '2026-10-13');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: encodeEventId(MORGAN_CAL, 'j1'), calendar_id: MORGAN_CAL, member_ids: ['morgan', 'jamie'] });
  });

  it('keeps a repeat instance on the calendar it is in, with the occurrence day in its id', async () => {
    stubGoogle((s) => (calOf(s.url) === MORGAN_CAL ? json({ items: [{ id: 'run_1', recurringEventId: 'run', summary: 'Run', start: { dateTime: '2026-10-14T07:00:00-04:00' }, end: { dateTime: '2026-10-14T07:30:00-04:00' } }] }) : json({ items: [] })));
    const [ev] = await listed(provider(withCalendars), '2026-10-14', '2026-10-14');
    expect(ev).toMatchObject({ id: encodeEventId(MORGAN_CAL, 'run@2026-10-14'), series_id: encodeEventId(MORGAN_CAL, 'run'), member_ids: ['morgan'] });
  });
});

describe('calendar get, create, update, remove', () => {
  const master = {
    id: 'piano1',
    summary: 'Piano',
    start: { dateTime: '2026-10-06T16:00:00-04:00', timeZone: 'America/Toronto' },
    end: { dateTime: '2026-10-06T16:30:00-04:00', timeZone: 'America/Toronto' },
    recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
    extendedProperties: { private: { fd_members: 'nora', fd_by: 'morgan' } },
  };

  it('get reads the series master with its RRULE, from an occurrence id too', async () => {
    const g = stubGoogle(() => json(master));
    const ev = await provider().get(encodeEventId('primary', 'piano1@2026-10-12'));
    expect(g.api()[0]!.url.pathname).toBe(`${CAL}/piano1`);
    expect(ev).toMatchObject({ id: encodeEventId('primary', 'piano1'), rrule: 'FREQ=WEEKLY;BYDAY=TU', member_ids: ['nora'] });
  });

  it('get returns null for a missing event', async () => {
    stubGoogle(() => json({ error: { code: 404 } }, 404));
    expect(await provider().get(encodeEventId('primary', 'nope'))).toBeNull();
  });

  it('get returns null without calling Google for an id this app did not make', async () => {
    const g = stubGoogle(() => json(master));
    expect(await provider().get('nope')).toBeNull();
    expect(g.api()).toHaveLength(0);
  });

  it('create sends house-zone times, member tags and RRULE', async () => {
    const g = stubGoogle(() =>
      json({
        id: 'new1',
        summary: 'Soccer',
        start: { dateTime: '2026-10-13T17:00:00-04:00', timeZone: 'America/Toronto' },
        end: { dateTime: '2026-10-13T18:00:00-04:00', timeZone: 'America/Toronto' },
        recurrence: ['RRULE:FREQ=WEEKLY'],
        extendedProperties: { private: { fd_members: 'nora', fd_by: 'morgan' } },
      }),
    );
    const ev = await provider().create({
      title: 'Soccer',
      start: '2026-10-13T17:00:00-04:00',
      end: '2026-10-13T18:00:00-04:00',
      all_day: false,
      member_ids: ['nora'],
      rrule: 'FREQ=WEEKLY',
      added_by: 'morgan',
    });
    const [call] = g.api();
    expect(call!.method).toBe('POST');
    expect(JSON.parse(call!.text)).toEqual({
      summary: 'Soccer',
      start: { dateTime: '2026-10-13T17:00:00-04:00', timeZone: 'America/Toronto' },
      end: { dateTime: '2026-10-13T18:00:00-04:00', timeZone: 'America/Toronto' },
      recurrence: ['RRULE:FREQ=WEEKLY'],
      extendedProperties: { private: { fd_members: 'nora', fd_by: 'morgan' } },
    });
    expect(ev).toMatchObject({ id: encodeEventId('primary', 'new1'), rrule: 'FREQ=WEEKLY', member_ids: ['nora'], created_by: 'morgan' });
  });

  it('create sends all-day dates with no zone and no recurrence', async () => {
    const g = stubGoogle(() => json({ id: 'camp', summary: 'Camp', start: { date: '2026-10-19' }, end: { date: '2026-10-21' } }));
    await provider().create({ title: 'Camp', start: '2026-10-19', end: '2026-10-21', all_day: true, member_ids: [] });
    const body = JSON.parse(g.api()[0]!.text) as Record<string, unknown>;
    expect(body.start).toEqual({ date: '2026-10-19' });
    expect(body.end).toEqual({ date: '2026-10-21' });
    expect(body).not.toHaveProperty('recurrence');
  });

  it('create writes one member to their own calendar, and several people or nobody to the family calendar', async () => {
    const g = stubGoogle(() => json({ id: 'new', summary: 'x', start: { date: '2026-10-13' }, end: { date: '2026-10-14' } }));
    const input = { title: 'x', start: '2026-10-13', end: '2026-10-14', all_day: true };
    await provider(withCalendars).create({ ...input, member_ids: ['morgan'] });
    await provider(withCalendars).create({ ...input, member_ids: ['morgan', 'jamie'] });
    await provider(withCalendars).create({ ...input, member_ids: ['nora'] }); // no calendar: the family's
    await provider(withCalendars).create({ ...input, member_ids: [] });
    expect(g.api().map((c) => calOf(c.url))).toEqual([MORGAN_CAL, 'primary', 'primary', 'primary']);
    expect(JSON.parse(g.api()[1]!.text).extendedProperties.private.fd_members).toBe('morgan,jamie');
  });

  it('update patches only what changed and keeps fd_by', async () => {
    const g = stubGoogle((s) =>
      s.method === 'GET'
        ? json(master)
        : json({ ...master, summary: 'Piano lesson', extendedProperties: { private: { fd_members: 'nora,felix', fd_by: 'morgan' } } }),
    );
    const ev = await provider().update(encodeEventId('primary', 'piano1@2026-10-12'), {
      title: 'Piano lesson',
      member_ids: ['nora', 'felix'],
      start: '2026-10-06T16:30:00-04:00',
      end: '2026-10-06T17:00:00-04:00',
    });
    const [get, patch] = g.api();
    expect(get!.method).toBe('GET');
    expect(patch!.method).toBe('PATCH');
    expect(patch!.url.pathname).toBe(`${CAL}/piano1`);
    const body = JSON.parse(patch!.text) as Record<string, unknown>;
    expect(body).toEqual({
      summary: 'Piano lesson',
      start: { dateTime: '2026-10-06T16:30:00-04:00', timeZone: 'America/Toronto' },
      end: { dateTime: '2026-10-06T17:00:00-04:00', timeZone: 'America/Toronto' },
      extendedProperties: { private: { fd_members: 'nora,felix', fd_by: 'morgan' } },
    });
    expect(ev).toMatchObject({ title: 'Piano lesson', member_ids: ['nora', 'felix'], rrule: 'FREQ=WEEKLY;BYDAY=TU' });
  });

  it('a PATCH that changes the members moves the event first, then patches it where it now is', async () => {
    const morgan = { id: 'evB', summary: 'Gym', start: { dateTime: '2026-10-13T07:00:00-04:00' }, end: { dateTime: '2026-10-13T07:45:00-04:00' }, extendedProperties: { private: { fd_members: 'morgan', fd_by: 'morgan' } } };
    const g = stubGoogle((s) => {
      if (s.method === 'GET') return json(morgan);
      if (s.url.pathname.endsWith('/move')) return json(morgan);
      if (s.method === 'PATCH') return json({ ...morgan, extendedProperties: { private: { fd_members: 'morgan,jamie', fd_by: 'morgan' } } });
      return undefined;
    });
    const ev = await provider(withCalendars).update(encodeEventId(MORGAN_CAL, 'evB'), { member_ids: ['morgan', 'jamie'] });
    const [get, move, patch] = g.api();
    expect(get!.method).toBe('GET');
    expect(get!.url.pathname).toBe(`/calendar/v3/calendars/${seg(MORGAN_CAL)}/events/evB`);
    expect(move!.method).toBe('POST');
    expect(move!.url.pathname).toBe(`/calendar/v3/calendars/${seg(MORGAN_CAL)}/events/evB/move`);
    expect(move!.url.searchParams.get('destination')).toBe('primary');
    expect(patch!.method).toBe('PATCH');
    expect(patch!.url.pathname).toBe(`${CAL}/evB`);
    expect(JSON.parse(patch!.text)).toEqual({ extendedProperties: { private: { fd_members: 'morgan,jamie', fd_by: 'morgan' } } });
    expect(ev).toMatchObject({ id: encodeEventId('primary', 'evB'), calendar_id: 'primary', member_ids: ['morgan', 'jamie'] });
  });

  it('a title-only PATCH stays on its calendar and never moves it', async () => {
    const morgan = { id: 'evB', summary: 'Gym', start: { dateTime: '2026-10-13T07:00:00-04:00' }, end: { dateTime: '2026-10-13T07:45:00-04:00' }, extendedProperties: { private: { fd_members: 'morgan' } } };
    const g = stubGoogle((s) => (s.method === 'GET' ? json(morgan) : json({ ...morgan, summary: 'Gym (early)' })));
    const ev = await provider(withCalendars).update(encodeEventId(MORGAN_CAL, 'evB'), { title: 'Gym (early)' });
    expect(g.api().map((c) => c.method)).toEqual(['GET', 'PATCH']);
    expect(g.api()[1]!.url.pathname).toBe(`/calendar/v3/calendars/${seg(MORGAN_CAL)}/events/evB`);
    expect(ev).toMatchObject({ id: encodeEventId(MORGAN_CAL, 'evB'), title: 'Gym (early)', member_ids: ['morgan'] });
  });

  it('update returns null and writes nothing for a missing event', async () => {
    const g = stubGoogle(() => json({ error: { code: 404 } }, 404));
    expect(await provider().update(encodeEventId('primary', 'gone'), { title: 'x' })).toBeNull();
    expect(g.api().map((c) => c.method)).toEqual(['GET']);
  });

  it('remove deletes the series for an occurrence id, on the calendar the id names', async () => {
    const g = stubGoogle(() => empty(204));
    expect(await provider().remove(encodeEventId('primary', 'piano1@2026-10-12'))).toBe(true);
    expect(g.api()[0]!.method).toBe('DELETE');
    expect(g.api()[0]!.url.pathname).toBe(`${CAL}/piano1`);

    const b = stubGoogle(() => empty(204));
    expect(await provider(withCalendars).remove(encodeEventId(MORGAN_CAL, 'evB'))).toBe(true);
    expect(calOf(b.api()[0]!.url)).toBe(MORGAN_CAL);

    stubGoogle(() => empty(404));
    expect(await provider().remove(encodeEventId('primary', 'gone'))).toBe(false);
  });
});
