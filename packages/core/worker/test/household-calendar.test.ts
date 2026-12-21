import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEventView, CalendarEventsResponse } from '@fd/shared';
import { decodeEventId } from '../src/calendar/ids.ts';
import { getDb } from '../src/db/index.ts';
import { calCacheEvents, calSyncState, calendarEvents, calendarSubscriptions } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { connectAccount, env, json, resetGoogle, stubGoogle, type Seen } from './google-fake.ts';
import { householdSend, requestsWith, signedInRequest, type SignedIn } from './helpers.ts';

/**
 * The household's calendar as one (providers/household-calendar.ts) over HTTP: the built-in calendar, Google when an adult is
 * connected and the Google client is set, and the ICS subscriptions, merged. The Google Calendar API is a stub that keeps
 * what it is sent; the feed host and DNS are stubbed too. Names are fictional.
 *
 * Example household (household.example.json): the family calendar is mock-family, and each member has a calendar of their
 * own (morgan's connection holds them all: no member names a calendar owner). Nora has none.
 */
const WITH_GOOGLE: Partial<Env> = { CALENDAR_PROVIDER: 'builtin', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret' };
const FEED = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:school-1@example.org', 'DTSTART:20260310T140000Z', 'DTEND:20260310T150000Z', 'SUMMARY:School concert', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
const RANGE = '/api/calendar/events?from=2026-03-01&to=2026-03-31';

let google: ReturnType<typeof stubGoogle>;
/** The Calendar API's answer for a request to www.googleapis.com (the stub returns undefined: the test fails loudly). */
let calendarApi: (s: Seen) => Response | undefined;

beforeEach(async () => {
  calendarApi = () => undefined;
  google = stubGoogle((s) => {
    if (s.url.hostname === 'cloudflare-dns.com') {
      return Response.json({ Status: 0, Answer: s.url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] });
    }
    if (s.url.hostname === 'feeds.example.com') return new Response(FEED, { status: 200 });
    if (s.url.hostname === 'oauth2.googleapis.com') return new Response(null, { status: 200 }); // revoke
    return calendarApi(s);
  });
  await resetGoogle();
  const db = getDb(env.DB);
  await db.delete(calendarSubscriptions);
  await db.delete(calCacheEvents);
  await db.delete(calSyncState);
  await db.delete(calendarEvents);
});
afterEach(() => vi.restoreAllMocks());

/** The events the household's calendar shows over March 2026, and its warnings. */
async function listed(as: SignedIn): Promise<CalendarEventsResponse> {
  const res = await as.get(RANGE);
  expect(res.status).toBe(200);
  return as.json<CalendarEventsResponse>(res);
}
const titles = (events: CalendarEventView[]) => events.map((e) => e.title).sort();

/** A Google event as the Calendar API lists it. */
const gEvent = (id: string, summary: string, day: string) => ({
  id,
  summary,
  start: { dateTime: `${day}T10:00:00-05:00`, timeZone: 'America/Toronto' },
  end: { dateTime: `${day}T11:00:00-05:00`, timeZone: 'America/Toronto' },
});

/** The Calendar API answers each calendar's events, and keeps what it is sent (a POST answers with the event). */
const calendars = (items: Record<string, unknown[]>): ((s: Seen) => Response | undefined) => (s) => {
  if (s.url.hostname !== 'www.googleapis.com') return undefined;
  const calendarId = decodeURIComponent(s.url.pathname.split('/')[4]!);
  if (s.method === 'GET' && s.url.pathname.endsWith('/events')) return json({ items: items[calendarId] ?? [] });
  if (s.method === 'POST' && s.url.pathname.endsWith('/events')) return json({ id: 'g-picnic', status: 'confirmed', ...(JSON.parse(s.text) as object) });
  return undefined;
};

/** Every Google Calendar API call made (the token and revoke calls left out). */
const googleCalls = () => google.seen.filter((s) => s.url.hostname === 'www.googleapis.com');

async function adultAs(over: Partial<Env> = WITH_GOOGLE): Promise<SignedIn> {
  const { cookie } = await signedInRequest('morgan');
  return requestsWith(cookie, householdSend(over));
}

const SWIM = { title: 'Swim', all_day: false, member_ids: [], start: '2026-03-04T09:30:00-05:00', end: '2026-03-04T10:00:00-05:00' };

describe('the household calendar reads every source together', () => {
  it('shows the built-in and subscription events, and warns when Google does not answer', async () => {
    const as = await adultAs();
    // made before Google is connected, so it is a built-in write
    const swim = await as.post('/api/calendar/events', { ...SWIM, title: 'Dentist' });
    expect(swim.status).toBe(201);
    expect(await as.json<CalendarEventView>(swim)).toMatchObject({ source: 'builtin' });
    expect((await as.post('/api/calendar/subscriptions', { name: 'School', url: 'https://feeds.example.com/school.ics?key=1234', member_ids: ['felix'] })).status).toBe(201);

    await connectAccount();
    calendarApi = () => json({ error: 'boom' }, 500);
    const body = await listed(as);
    expect(titles(body.events)).toEqual(['Dentist', 'School concert']);
    expect(body.warnings).toContainEqual(expect.objectContaining({ family: true, source: 'google', message: 'Google did not answer' }));
  });
});

describe('a write goes to the calendar it targets', () => {
  it('goes to Google when the family calendar is connected; a member with no calendar is refused', async () => {
    await connectAccount();
    calendarApi = calendars({});
    const as = await adultAs();

    const picnic = await as.post('/api/calendar/events', { title: 'Picnic', all_day: false, member_ids: [], start: '2026-03-07T12:00:00-05:00', end: '2026-03-07T13:00:00-05:00' });
    expect(picnic.status).toBe(201);
    const made = await as.json<CalendarEventView>(picnic);
    expect(made).toMatchObject({ title: 'Picnic', source: 'google' });
    expect(decodeEventId(made.id)?.calendarId).toBe('mock-family');
    expect(googleCalendarPosts()).toEqual(['/calendar/v3/calendars/mock-family/events']);

    const nora = await as.post('/api/calendar/events', { title: 'Swim club', all_day: false, member_ids: ['nora'], start: '2026-03-07T16:00:00-05:00', end: '2026-03-07T17:00:00-05:00' });
    expect(nora.status).toBe(400);
    expect(await as.json(nora)).toEqual({ error: 'invalid_request', message: 'that member has no calendar, so they cannot be added to an event' });
    expect(googleCalendarPosts()).toHaveLength(1);
  });

  it('stays built-in, and Google is never called, when the Google client is not set', async () => {
    await connectAccount();
    const as = await adultAs({ CALENDAR_PROVIDER: 'builtin' });
    const swim = await as.post('/api/calendar/events', SWIM);
    expect(swim.status).toBe(201);
    expect(await as.json<CalendarEventView>(swim)).toMatchObject({ source: 'builtin' });
    expect(titles((await listed(as)).events)).toEqual(['Swim']);
    expect(googleCalls()).toEqual([]);
  });
});

describe('disconnecting Google', () => {
  it('removes its events and its warnings at once; the built-in and subscription events stay', async () => {
    const as = await adultAs();
    expect((await as.post('/api/calendar/events', { ...SWIM, title: 'Dentist' })).status).toBe(201);
    expect((await as.post('/api/calendar/subscriptions', { name: 'School', url: 'https://feeds.example.com/school.ics?key=1234', member_ids: ['felix'] })).status).toBe(201);

    await connectAccount();
    calendarApi = calendars({ 'mock-family': [gEvent('p1', 'Family picnic', '2026-03-06')] });
    expect(titles((await listed(as)).events)).toEqual(['Dentist', 'Family picnic', 'School concert']);

    const gone = await as.post('/api/google/disconnect');
    expect(gone.status).toBe(200);
    const after = await listed(as);
    expect(titles(after.events)).toEqual(['Dentist', 'School concert']);
    expect(after.warnings).toEqual([]);
  });
});

describe('Google configured but never connected', () => {
  it('reads and writes stay built-in, and nothing fails or warns', async () => {
    const as = await adultAs();
    const swim = await as.post('/api/calendar/events', SWIM);
    expect(swim.status).toBe(201);
    expect(await as.json<CalendarEventView>(swim)).toMatchObject({ source: 'builtin' });
    const body = await listed(as);
    expect(titles(body.events)).toEqual(['Swim']);
    expect(body.warnings).toEqual([]);
    expect(googleCalls()).toEqual([]);
  });
});

/** The paths of the Calendar API's POST requests, in order. */
function googleCalendarPosts(): string[] {
  return googleCalls()
    .filter((s) => s.method === 'POST')
    .map((s) => s.url.pathname);
}
