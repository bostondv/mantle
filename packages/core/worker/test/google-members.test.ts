import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdConfig } from '@fd/shared';
import { encodeEventId } from '../src/calendar/ids.ts';
import { readAccount, KEYS, LEGACY_ACCOUNT_KEY, connectionStatus, type Connection } from '../src/google/store.ts';
import { getAccessToken, GoogleNotConnected, householdToken } from '../src/google/tokens.ts';
import { GoogleCalendarProvider } from '../src/providers/google-calendar.ts';
import type { Clock } from '../src/providers/types.ts';
import { connectAccount, empty, env, json, PRIMARY, resetGoogle, stubGoogle, type Seen } from './google-fake.ts';
import { encryptToken } from '../src/google/crypto.ts';

/**
 * Per-member Google connections, from the calendar side: each calendar is read and written with the connection of its
 * adult (the family calendar with the primary's), a calendar whose owner is not connected is skipped with a warning,
 * and the legacy single connection moves to the primary's key on first read.
 */

const clock: Clock = { now: () => Date.UTC(2026, 9, 12, 19, 20), timezone: 'America/Toronto', fixed: true };

/** The household: morgan is primary and owns the family calendar, morgan-cal and felix-cal; jamie owns jamie-cal. */
const house: HouseholdConfig = {
  name: 'Home',
  timezone: 'America/Toronto',
  primaryMember: 'morgan',
  location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
  groceryList: '',
  calendar: 'family-cal',
  members: [
    { id: 'morgan', name: 'Morgan', color: '#3D74F2', email: 'morgan@example.com', calendar: 'morgan-cal', calendarOwner: 'morgan' },
    { id: 'jamie', name: 'Jamie', color: '#E2508F', email: 'jamie@example.com', calendar: 'jamie-cal', calendarOwner: 'jamie' },
    { id: 'felix', name: 'Felix', color: '#F0A01A', kid: true, calendar: 'felix-cal', calendarOwner: 'morgan' },
    { id: 'nora', name: 'Nora', color: '#1FA36E', kid: true },
  ],
};

/** Each refresh token mints `at-<refresh token>`, so a request's Bearer says whose connection made it. */
const mint = (s: Seen) => json({ access_token: `at-${new URLSearchParams(s.text).get('refresh_token')}`, expires_in: 3600, token_type: 'Bearer' });

/** The calendar a request went to (the segment after /calendars/). */
const calOf = (s: Seen) => decodeURIComponent(s.url.pathname.split('/')[4]!);
const bearerOf = (s: Seen) => s.headers.get('authorization');

type Ev = Record<string, unknown> & { id: string };

/** A fake Calendar API over `events` (calendar id -> events). Creates get `new-<n>` ids; a move leaves `<id>-moved`. */
function fakeCalendar(events: Record<string, Ev[]>) {
  let seq = 0;
  return (s: Seen): Response | undefined => {
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?(\/move)?$/.exec(s.url.pathname);
    if (!m) return undefined;
    const cal = decodeURIComponent(m[1]!);
    const id = m[2] ? decodeURIComponent(m[2]) : undefined;
    const list = (events[cal] ??= []);
    if (!id && s.method === 'GET') return json({ items: list });
    if (!id && s.method === 'POST') {
      const ev = { ...(JSON.parse(s.text) as Record<string, unknown>), id: `new-${++seq}` } as Ev;
      list.push(ev);
      return json(ev);
    }
    const ev = list.find((e) => e.id === id);
    if (m[3]) {
      const dest = s.url.searchParams.get('destination')!;
      list.splice(list.indexOf(ev!), 1);
      const moved = { ...ev!, id: `${id}-moved` } as Ev;
      (events[dest] ??= []).push(moved);
      return json(moved);
    }
    if (!ev) return json({ error: { code: 404 } }, 404);
    if (s.method === 'GET') return json(ev);
    if (s.method === 'PATCH') {
      Object.assign(ev, JSON.parse(s.text));
      return json(ev);
    }
    if (s.method === 'DELETE') {
      list.splice(list.indexOf(ev), 1);
      return empty(204);
    }
    return undefined;
  };
}

const timed = (id: string, summary: string, priv: Record<string, string>): Ev => ({
  id,
  summary,
  start: { dateTime: '2026-10-12T16:00:00-04:00', timeZone: 'America/Toronto' },
  end: { dateTime: '2026-10-12T17:00:00-04:00', timeZone: 'America/Toronto' },
  extendedProperties: { private: priv },
});

const provider = (h: HouseholdConfig = house) => new GoogleCalendarProvider(env, clock, h);
const morgan: Connection = PRIMARY;
const jamie: Connection = { member: 'jamie', primary: 'morgan' };

beforeEach(async () => {
  await resetGoogle();
  await connectAccount('morgan@example.com', 'rt-morgan', 'morgan');
  await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
});
afterEach(() => vi.restoreAllMocks());

describe('reads: each calendar with its owner\'s connection', () => {
  it('the family and morgan\'s calendars use the primary; jamie\'s uses jamie; felix\'s (a kid\'s) uses the primary', async () => {
    const g = stubGoogle(fakeCalendar({}), { token: mint });
    await provider().listRange('2026-10-12', '2026-10-12');

    const byCal = new Map(g.api().map((s) => [calOf(s), bearerOf(s)]));
    expect(byCal.get('family-cal')).toBe('Bearer at-rt-morgan');
    expect(byCal.get('morgan-cal')).toBe('Bearer at-rt-morgan');
    expect(byCal.get('felix-cal')).toBe('Bearer at-rt-morgan');
    expect(byCal.get('jamie-cal')).toBe('Bearer at-rt-jamie');
    expect(byCal.size).toBe(4);
  });

  it('a member calendar whose owner is not connected is skipped with a warning; the rest still shows', async () => {
    await resetGoogle();
    await connectAccount('morgan@example.com', 'rt-morgan', 'morgan');
    const g = stubGoogle(fakeCalendar({ 'family-cal': [timed('ev1', 'Soccer', { fd_members: '' })], 'jamie-cal': [timed('ev2', 'Dentist', {})] }), { token: mint });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const range = await provider().listRange('2026-10-12', '2026-10-12');
    expect(range.warnings).toEqual([{ calendar_member: 'jamie', message: "Couldn't load Jamie's calendar" }]);
    expect(range.events.map((e) => e.title)).toEqual(['Soccer']);
    expect(g.api().map(calOf)).not.toContain('jamie-cal');
  });

  it('the family calendar is not skipped: its read fails the call when the primary is not connected', async () => {
    await resetGoogle();
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    stubGoogle(fakeCalendar({}), { token: mint });
    await expect(provider().listRange('2026-10-12', '2026-10-12')).rejects.toBeInstanceOf(GoogleNotConnected);
  });
});

describe('writes: the calendar\'s owner connection', () => {
  it('an event for jamie is created on jamie\'s calendar with jamie\'s token', async () => {
    const g = stubGoogle(fakeCalendar({}), { token: mint });
    const ev = await provider().create({ title: 'Yoga', start: '2026-10-12T09:00:00-04:00', end: '2026-10-12T10:00:00-04:00', all_day: false, member_ids: ['jamie'] });
    const post = g.api().find((s) => s.method === 'POST')!;
    expect(calOf(post)).toBe('jamie-cal');
    expect(bearerOf(post)).toBe('Bearer at-rt-jamie');
    expect(ev.calendar_id).toBe('jamie-cal');
    expect(ev.member_ids).toEqual(['jamie']);
  });

  it('an event for a member whose owner is not connected is refused (not_connected), and nothing is sent', async () => {
    await resetGoogle();
    await connectAccount('morgan@example.com', 'rt-morgan', 'morgan');
    const g = stubGoogle(fakeCalendar({}), { token: mint });
    await expect(provider().create({ title: 'Yoga', start: '2026-10-12T09:00:00-04:00', end: '2026-10-12T10:00:00-04:00', all_day: false, member_ids: ['jamie'] })).rejects.toBeInstanceOf(GoogleNotConnected);
    expect(g.api()).toHaveLength(0);
  });

  it('removing an event uses the token of the calendar it is on', async () => {
    const g = stubGoogle(fakeCalendar({ 'jamie-cal': [timed('evA', 'Yoga', {})] }), { token: mint });
    expect(await provider().remove(encodeEventId('jamie-cal', 'evA'))).toBe(true);
    const del = g.api().find((s) => s.method === 'DELETE')!;
    expect(calOf(del)).toBe('jamie-cal');
    expect(bearerOf(del)).toBe('Bearer at-rt-jamie');
  });

  it('moving an event between two calendars of the same connection uses Google\'s move, with that connection', async () => {
    const g = stubGoogle(fakeCalendar({ 'family-cal': [timed('ev1', 'Piano', { fd_members: '' })] }), { token: mint });
    const updated = await provider().update(encodeEventId('family-cal', 'ev1'), { member_ids: ['felix'] });
    const move = g.api().find((s) => s.url.pathname.endsWith('/move'))!;
    expect(move.url.searchParams.get('destination')).toBe('felix-cal');
    expect(bearerOf(move)).toBe('Bearer at-rt-morgan');
    expect(updated!.calendar_id).toBe('felix-cal');
  });

  it('moving an event to another person\'s calendar copies it there with their token, then removes the original', async () => {
    const events = { 'family-cal': [timed('ev1', 'Soccer', { fd_members: '', fd_by: 'morgan' })] };
    const g = stubGoogle(fakeCalendar(events), { token: mint });
    const updated = await provider().update(encodeEventId('family-cal', 'ev1'), { member_ids: ['jamie'], title: 'Soccer practice' });

    expect(g.api().some((s) => s.url.pathname.endsWith('/move'))).toBe(false);
    const post = g.api().find((s) => s.method === 'POST')!;
    expect(calOf(post)).toBe('jamie-cal');
    expect(bearerOf(post)).toBe('Bearer at-rt-jamie');
    expect(JSON.parse(post.text)).toMatchObject({
      summary: 'Soccer practice',
      extendedProperties: { private: { fd_members: 'jamie', fd_by: 'morgan' } },
    });
    const del = g.api().find((s) => s.method === 'DELETE')!;
    expect(calOf(del)).toBe('family-cal');
    expect(bearerOf(del)).toBe('Bearer at-rt-morgan');
    expect(updated).toMatchObject({ calendar_id: 'jamie-cal', title: 'Soccer practice', member_ids: ['jamie'] });
    expect(events['family-cal']).toEqual([]);
  });
});

describe('the legacy single connection', () => {
  /** The account as it was stored before per-member connections: under google:account. */
  async function legacyOnly() {
    await resetGoogle();
    await env.CACHE.put(LEGACY_ACCOUNT_KEY, JSON.stringify({
      email: 'family@example.com',
      scopes: [],
      refresh: await encryptToken('rt-legacy', env.SESSION_KEY),
      connected_at: 1,
    }));
  }

  it('moves to the primary\'s key on the first read, once, and the token comes from it', async () => {
    await legacyOnly();
    const g = stubGoogle(() => undefined, { token: mint });
    expect(await getAccessToken(env, morgan)).toBe('at-rt-legacy');
    expect(await env.CACHE.get(LEGACY_ACCOUNT_KEY)).toBeNull();
    expect(await readAccount(env.CACHE, morgan)).toMatchObject({ email: 'family@example.com' });
    // a second read is served from the moved account, with no further legacy handling
    expect(await householdToken(env, house)).toBe('at-rt-legacy');
    expect(g.seen.filter((s) => s.url.pathname === '/token')).toHaveLength(1);
  });

  it('is not taken by a member who is not the primary', async () => {
    await legacyOnly();
    stubGoogle(() => undefined, { token: mint });
    await expect(getAccessToken(env, jamie)).rejects.toBeInstanceOf(GoogleNotConnected);
    expect(await env.CACHE.get(LEGACY_ACCOUNT_KEY)).not.toBeNull();
    expect(await env.CACHE.get(KEYS.account('jamie'))).toBeNull();
  });

  it('shows as the primary\'s connection in the status', async () => {
    await legacyOnly();
    expect(await connectionStatus(env, morgan)).toMatchObject({ connected: true, email: 'family@example.com' });
  });
});
