import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CalendarEventView, CalendarEventsResponse, CalendarSubscription, CalendarSubscriptionsResponse } from '@fd/shared';
import { decodeEventId } from '../src/calendar/ids.ts';
import { feedCalendarId } from '../src/calendar/feeds.ts';
import { getDb } from '../src/db/index.ts';
import { calCacheEvents, calendarEvents, calendarSubscriptions } from '../src/db/schema.ts';
import { HOME, env, frameSignedIn, householdSend, inHousehold, kidSignedIn, requestsWith, signedInRequest, type SignedIn } from './helpers.ts';

/**
 * ICS subscriptions over HTTP (routes/subscriptions.ts, calendar/feeds.ts). The web is stubbed: DNS over HTTPS answers the
 * address the test sets, and the feed's host answers with the reply the test sets. Feed names and events are fictional.
 * The local clock is fixed (CLOCK=fixed), so the refresh times below are exact.
 */
const FAMILY_FEED = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:assembly-1@example.org',
  'DTSTART:20260305T140000Z',
  'DTEND:20260305T150000Z',
  'SUMMARY:Assembly',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:art-club@example.org',
  'DTSTART;TZID=America/Toronto:20260302T153000',
  'DTEND;TZID=America/Toronto:20260302T163000',
  'RRULE:FREQ=WEEKLY;COUNT=2',
  'SUMMARY:Art club',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const OTHER_FEED = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:parents@example.org', 'DTSTART:20260311T220000Z', 'DTEND:20260311T230000Z', 'SUMMARY:Parent night', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

const PUBLIC_ADDRESS = '93.184.216.34';
const SCHOOL = 'https://feeds.example.com/school/family.ics?key=ab12';

let feedText = FAMILY_FEED;
let resolvesTo = PUBLIC_ADDRESS;
let feedReply: (url: URL, init?: RequestInit) => Response = () => new Response(feedText, { status: 200, headers: { etag: '"v1"' } });
/** Every address the code asked for (the DNS answers and the feed reads), in order. */
const asked: string[] = [];

beforeEach(async () => {
  feedText = FAMILY_FEED;
  resolvesTo = PUBLIC_ADDRESS;
  feedReply = () => new Response(feedText, { status: 200, headers: { etag: '"v1"' } });
  asked.length = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    asked.push(url.href);
    if (url.hostname === 'cloudflare-dns.com') {
      const answer = url.searchParams.get('type') === 'A' ? [{ type: 1, data: resolvesTo }] : [];
      return Response.json({ Status: 0, Answer: answer });
    }
    return feedReply(url, init);
  });
  const db = getDb(env.DB);
  await db.delete(calendarSubscriptions);
  await db.delete(calCacheEvents);
  await db.delete(calendarEvents);
});
afterEach(() => vi.restoreAllMocks());

/** The app as a signed-in adult sees it: the built-in calendar, no Google. */
async function adult(who = 'morgan'): Promise<SignedIn> {
  const { cookie } = await signedInRequest(who);
  return requestsWith(cookie, householdSend({ CALENDAR_PROVIDER: 'builtin' }));
}

async function addFeed(as: SignedIn, over: Record<string, unknown> = {}): Promise<CalendarSubscription> {
  const res = await as.post('/api/calendar/subscriptions', { name: 'School', url: SCHOOL, member_ids: ['felix'], ...over });
  expect(res.status).toBe(201);
  return as.json<CalendarSubscription>(res);
}

/** The events a feed shows over March 2026 (its source is 'ics'). */
async function feedEvents(as: SignedIn): Promise<CalendarEventView[]> {
  const res = await as.get('/api/calendar/events?from=2026-03-01&to=2026-03-31');
  expect(res.status).toBe(200);
  return (await as.json<CalendarEventsResponse>(res)).events.filter((e) => e.source === 'ics');
}

const titles = (events: CalendarEventView[]) => events.map((e) => e.title).sort();
const SCHOOL_EVENTS = ['Art club', 'Art club', 'Assembly'];

/** The stored row of a feed (refresh times and failure count), read straight from the database. */
const rowOf = (id: string) => getDb(env.DB).select().from(calendarSubscriptions).where(eq(calendarSubscriptions.id, id)).get();

describe('adding and reading a feed', () => {
  it('reads a feed at once: its events show read only, and the address stays masked', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    expect(sub).toMatchObject({ name: 'School', url: 'feeds.example.com/…ab12', member_ids: ['felix'], last_error: null });
    expect(sub.last_synced_at).not.toBeNull();
    expect(JSON.stringify(sub)).not.toContain('school/family');
    expect(JSON.stringify(sub)).not.toContain('key=');

    const events = await feedEvents(as);
    expect(titles(events)).toEqual(SCHOOL_EVENTS);
    for (const e of events) expect(e).toMatchObject({ source: 'ics', source_name: 'School', read_only: true });
    const assembly = events.find((e) => e.title === 'Assembly')!;
    expect(assembly.start).toBe('2026-03-05T09:00:00-05:00');
    expect(assembly.members.map((m) => m.id)).toEqual(['felix']);
  });

  it('lists the feeds, masked, with the limit', async () => {
    const as = await adult();
    await addFeed(as);
    const body = await as.json<CalendarSubscriptionsResponse>(await as.get('/api/calendar/subscriptions'));
    expect(body.limit).toBe(10);
    expect(body.subscriptions.map((s) => s.url)).toEqual(['feeds.example.com/…ab12']);
  });

  it('reads webcal:// as https:// and masks the address the same way', async () => {
    const as = await adult();
    const sub = await addFeed(as, { url: 'webcal://feeds.example.com/school/family.ics?key=cd34' });
    expect(sub.url).toBe('feeds.example.com/…cd34');
    expect(asked).toContain('https://feeds.example.com/school/family.ics?key=cd34');
  });

  it('refuses an address that is not https or is private, says why, and asks the network for nothing', async () => {
    const as = await adult();
    const refusals: [string, string][] = [
      ['http://feeds.example.com/cal.ics', 'The address must start with https:// or webcal://.'],
      ['https://192.168.1.10/cal.ics', 'That address is on a private network, so it cannot be read.'],
      ['https://user:pw@feeds.example.com/cal.ics', 'The address must not include a user name or password.'],
      ['https://feeds.example.com:8443/cal.ics', 'The address must use the standard https port.'],
      ['https://localhost/cal.ics', 'That host cannot be used.'],
    ];
    for (const [url, reason] of refusals) {
      const res = await as.post('/api/calendar/subscriptions', { name: 'Nope', url });
      expect(res.status).toBe(400);
      expect(await as.json(res)).toEqual({ error: 'invalid_url', message: reason });
    }
    expect(asked).toEqual([]);
  });

  it('refuses a name that resolves to a private address when it is read, and never asks that address', async () => {
    resolvesTo = '10.0.0.1';
    const as = await adult();
    const sub = await addFeed(as);
    expect(sub.last_error).toBe('refused');
    expect(asked.some((u) => u.startsWith('https://feeds.example.com'))).toBe(false);
    expect(await feedEvents(as)).toEqual([]);
  });

  it('refuses a feed that redirects to the cloud metadata address, and never asks it', async () => {
    feedReply = () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data/' } });
    const as = await adult();
    const sub = await addFeed(as);
    expect(sub.last_error).toBe('refused');
    expect(asked.some((u) => u.includes('169.254.169.254'))).toBe(false);
  });

  it('a failing feed warns and keeps its events, and the built-in events still show', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    const dentist = await as.post('/api/calendar/events', {
      title: 'Dentist',
      all_day: false,
      member_ids: [],
      start: '2026-03-04T09:30:00-05:00',
      end: '2026-03-04T10:00:00-05:00',
    });
    expect(dentist.status).toBe(201);
    feedReply = () => new Response('gone', { status: 500 });
    expect((await as.json<CalendarSubscription>(await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`))).last_error).toBe('http_500');

    const body = await as.json<CalendarEventsResponse>(await as.get('/api/calendar/events?from=2026-03-01&to=2026-03-31'));
    expect(body.warnings).toEqual([expect.objectContaining({ source: 'ics', source_name: 'School', message: "Couldn't load School" })]);
    expect(titles(body.events.filter((e) => !e.kind))).toEqual(['Art club', 'Art club', 'Assembly', 'Dentist']);
  });
});

describe('refreshing a feed', () => {
  it('keeps the last good events and records the error when a refresh fails', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    feedReply = () => new Response('gone', { status: 500 });
    const res = await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    expect(res.status).toBe(200);
    expect(await as.json<CalendarSubscription>(res)).toMatchObject({ last_error: 'http_500' });
    expect(titles(await feedEvents(as))).toEqual(SCHOOL_EVENTS);
  });

  it('backs off: an hour after the first failure, twice that after the second, and a day at most', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    feedReply = () => new Response('gone', { status: 503 });
    await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    const first = (await rowOf(sub.id))!;
    expect(first.failures).toBe(1);
    await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    const second = (await rowOf(sub.id))!;
    expect(second.failures).toBe(2);
    expect(second.next_sync_at - first.next_sync_at).toBe(60 * 60_000);
    for (let i = 0; i < 9; i++) await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    const eleventh = (await rowOf(sub.id))!;
    expect(eleventh.failures).toBe(11);
    expect(eleventh.next_sync_at - first.next_sync_at).toBe(23 * 60 * 60_000);
  });

  it('answers 304 (nothing changed): the next read is conditional, and the error clears', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    feedReply = () => new Response('gone', { status: 500 });
    await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    expect((await rowOf(sub.id))!.last_error).toBe('http_500');

    const seen: Headers[] = [];
    feedReply = (_url, init) => {
      seen.push(new Headers(init?.headers));
      return new Response(null, { status: 304 });
    };
    const res = await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    expect(seen[0]!.get('if-none-match')).toBe('"v1"');
    expect(await as.json<CalendarSubscription>(res)).toMatchObject({ last_error: null });
    expect(titles(await feedEvents(as))).toEqual(SCHOOL_EVENTS);
  });

  it('refuses a body that is not a calendar and keeps the events it had', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    feedText = '<html><body>Sign in to continue</body></html>';
    const res = await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    expect(await as.json<CalendarSubscription>(res)).toMatchObject({ last_error: 'not_a_calendar' });
    expect(titles(await feedEvents(as))).toEqual(SCHOOL_EVENTS);
  });

  it('refuses a body declared larger than the cap before reading it', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    feedReply = () => new Response('small', { status: 200, headers: { 'content-length': '6000000' } });
    const res = await as.post(`/api/calendar/subscriptions/${sub.id}/refresh`);
    expect(await as.json<CalendarSubscription>(res)).toMatchObject({ last_error: 'too_large' });
  });

  it('a new address replaces the old events: the old ones go at once and the new ones show', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    feedText = OTHER_FEED;
    const res = await as.patch(`/api/calendar/subscriptions/${sub.id}`, { url: 'https://feeds.example.com/other.ics?key=zz99' });
    expect(res.status).toBe(200);
    expect(await as.json<CalendarSubscription>(res)).toMatchObject({ url: 'feeds.example.com/…zz99', last_error: null });
    expect(titles(await feedEvents(as))).toEqual(['Parent night']);
  });

  it('a name, colour or member change does not read the feed again', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    const reads = () => asked.filter((u) => u.startsWith('https://feeds.example.com')).length;
    const before = reads();
    const res = await as.patch(`/api/calendar/subscriptions/${sub.id}`, { name: 'School (term 2)', color: '#2F7D5B', member_ids: ['felix', 'jamie'] });
    expect(res.status).toBe(200);
    expect(await as.json<CalendarSubscription>(res)).toMatchObject({ name: 'School (term 2)', color: '#2F7D5B', member_ids: ['felix', 'jamie'] });
    expect(reads()).toBe(before);
  });
});

describe('removing a feed and the limit', () => {
  it('removes the feed and its cached events', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    expect((await as.del(`/api/calendar/subscriptions/${sub.id}`)).status).toBe(204);
    expect(await feedEvents(as)).toEqual([]);
    const cached = await getDb(env.DB).select().from(calCacheEvents).where(eq(calCacheEvents.calendar_id, feedCalendarId(sub.id))).all();
    expect(cached).toEqual([]);
    expect((await as.json<CalendarSubscriptionsResponse>(await as.get('/api/calendar/subscriptions'))).subscriptions).toEqual([]);
  });

  it('allows ten feeds a household and refuses the eleventh', async () => {
    const as = await adult();
    for (let i = 1; i <= 10; i++) await addFeed(as, { name: `Feed ${i}`, url: `https://feeds.example.com/feed-${i}.ics?key=k${i}` });
    const res = await as.post('/api/calendar/subscriptions', { name: 'Feed 11', url: 'https://feeds.example.com/feed-11.ics?key=k11' });
    expect(res.status).toBe(409);
    expect(await as.json(res)).toMatchObject({ error: 'limit' });
  }, 60_000);
});

describe('who may change feeds', () => {
  it('lets a kid and a frame read the feeds, but not change them', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    const kidAs = requestsWith((await kidSignedIn('nora')).cookie, householdSend({ CALENDAR_PROVIDER: 'builtin' }));
    const frameAs = requestsWith((await frameSignedIn()).cookie, householdSend({ CALENDAR_PROVIDER: 'builtin' }));

    expect((await kidAs.get('/api/calendar/subscriptions')).status).toBe(200);
    expect((await frameAs.get('/api/calendar/subscriptions')).status).toBe(200);
    expect((await kidAs.post('/api/calendar/subscriptions', { name: 'Nope', url: 'https://feeds.example.com/x.ics' })).status).toBe(403);
    expect((await frameAs.post('/api/calendar/subscriptions', { name: 'Nope', url: 'https://feeds.example.com/x.ics' })).status).toBe(403);
    expect((await kidAs.patch(`/api/calendar/subscriptions/${sub.id}`, { name: 'Mine' })).status).toBe(403);
    expect((await frameAs.post(`/api/calendar/subscriptions/${sub.id}/refresh`)).status).toBe(403);
    expect((await kidAs.del(`/api/calendar/subscriptions/${sub.id}`)).status).toBe(403);
    expect((await as.get('/api/calendar/subscriptions')).status).toBe(200);
    expect(titles(await feedEvents(as))).toEqual(SCHOOL_EVENTS);
  });
});

describe('a feed event is read only', () => {
  it('answers 403 read_only to a change or a removal of it, and keeps it', async () => {
    const as = await adult();
    await addFeed(as);
    const [assembly] = (await feedEvents(as)).filter((e) => e.title === 'Assembly');
    const path = `/api/calendar/events/${encodeURIComponent(assembly!.id)}`;
    const patched = await as.patch(path, { title: 'Moved' });
    expect(patched.status).toBe(403);
    expect(await as.json(patched)).toMatchObject({ error: 'read_only' });
    const removed = await as.del(path);
    expect(removed.status).toBe(403);
    expect(await as.json(removed)).toMatchObject({ error: 'read_only' });
    expect(titles(await feedEvents(as))).toContain('Assembly');
  });
});

describe('a feed belongs to its household', () => {
  it('is stored in its own household object, and in no other', async () => {
    const as = await adult();
    await addFeed(as);
    const count = (householdId: string) =>
      inHousehold(householdId, (storage) => storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM calendar_subscriptions').one().n);
    expect(await count(HOME)).toBe(1);
    expect(await count('another-home')).toBe(0);
  });
});

describe('feed event ids', () => {
  it('name the feed, so they are never taken for a built-in or Google event', async () => {
    const as = await adult();
    const sub = await addFeed(as);
    const [assembly] = (await feedEvents(as)).filter((e) => e.title === 'Assembly');
    expect(decodeEventId(assembly!.id)?.calendarId).toBe(feedCalendarId(sub.id));
  });
});
