import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CalendarEventsResponse, HouseholdConfig, HouseholdResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { resyncMealsCalendar, syncMealSlots, syncMealsToCalendar, type MealSyncContext, type SlotKey } from '../src/meals/calendar-sync.ts';
import { GoogleCalendarProvider } from '../src/providers/google-calendar.ts';
import { FixedClock } from '../src/providers/mock-misc.ts';
import type { Providers } from '../src/providers/index.ts';
import { connectAccount, env, json, resetGoogle, stubGoogle, type Seen } from './google-fake.ts';
import { householdSend, requestsWith, signedInRequest, type SignedIn } from './helpers.ts';

// Planned meals on the family calendar. The Google path runs the real provider against a stubbed Calendar API that
// keeps events in memory; the HTTP path runs the mock calendar (the local default).

const db = getDb(env.DB);
const clock = new FixedClock('America/Toronto'); // Mon 2026-10-12 15:20 Toronto
const TODAY = '2026-10-12';
const DINNER: SlotKey = { date: TODAY, meal: 'dinner' };
const CAL = '/calendar/v3/calendars/family-cal/events';
const ANY_CAL = /^\/calendar\/v3\/calendars\/[^/]+\/events(\/[^/]+)?$/;
const household: HouseholdConfig = {
  name: 'Home',
  timezone: 'America/Toronto',
  primaryMember: 'morgan',
  location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
  groceryList: '',
  calendar: 'family-cal',
  members: [{ id: 'morgan', name: 'Morgan', color: '#3D74F2', calendar: 'morgan-cal' }],
};
const ORIGIN = env.PUBLIC_ORIGIN;

const DEFAULT_SETTINGS = {
  meals_to_calendar: false,
  meals_calendar_slots: ['dinner'] as ('breakfast' | 'lunch' | 'dinner')[],
  meal_times: { breakfast: '07:30', lunch: '12:00', dinner: '17:30' },
  meals_color: '10',
};

/** Writes the settings row and drops this isolate's household cache (so HTTP reads see it). */
async function setSettings(over: Partial<typeof DEFAULT_SETTINGS>) {
  await db.update(schema.householdSettings).set(over).where(eq(schema.householdSettings.id, 1));
}

const ctx = (): MealSyncContext => ({
  db,
  providers: { clock, calendar: new GoogleCalendarProvider(env, clock, household) } as unknown as Providers,
  household,
  origin: ORIGIN,
});

/** A Calendar API that keeps events in memory, with failures switched on per method. */
function fakeCalendar() {
  const events = new Map<string, Record<string, unknown>>();
  const fail = { method: null as string | null };
  let seq = 0;
  const g = stubGoogle((s: Seen) => {
    if (!ANY_CAL.test(s.url.pathname)) return undefined;
    if (fail.method === s.method) return json({ error: 'boom' }, 500);
    const id = decodeURIComponent(s.url.pathname.slice(s.url.pathname.lastIndexOf('/') + 1));
    if (s.method === 'GET' && s.url.pathname.endsWith('/events')) return json({ items: [...events.values()] });
    if (s.method === 'POST') {
      const created = { id: `g${++seq}`, status: 'confirmed', ...(JSON.parse(s.text) as object) };
      events.set(created.id, created);
      return json(created);
    }
    const ev = events.get(id);
    if (s.method === 'GET') return ev ? json(ev) : json({}, 404);
    if (s.method === 'PATCH') {
      if (!ev) return json({}, 404);
      const next = { ...ev, ...(JSON.parse(s.text) as object) };
      events.set(id, next);
      return json(next);
    }
    if (s.method === 'DELETE') {
      if (!ev) return new Response(null, { status: 410 });
      events.delete(id);
      return new Response(null, { status: 204 });
    }
    return undefined;
  });
  return { ...g, events, fail, writes: () => g.api().filter((s) => s.method !== 'GET') };
}

const linksNow = () => db.select().from(schema.mealEventLinks).all();

async function recipe(id: string, title: string, emoji: string, prep: number, cook: number) {
  await db.insert(schema.recipes).values({ id, title, emoji, prep_minutes: prep, cook_minutes: cook, tags: [], favourite: false, created_at: 1, updated_at: 1 });
}

let seq = 0;
/** A dish in a slot: a recipe, or free text when `recipe` is omitted. */
async function dish(date: string, meal: 'breakfast' | 'lunch' | 'dinner', position: number, what: { recipe?: string; text?: string }) {
  await db.insert(schema.mealEntries).values({
    id: `me-test-${++seq}`, date, meal, position, recipe_id: what.recipe ?? null, free_text: what.recipe ? null : (what.text ?? 'Leftovers'),
    cooked_at: null, servings: null, added_by: null,
  });
}

beforeEach(async () => {
  await db.delete(schema.mealEventLinks);
  await db.delete(schema.mealEntries);
  await db.delete(schema.recipes);
  await setSettings(DEFAULT_SETTINGS);
  await resetGoogle();
  await connectAccount();
});
afterEach(() => vi.restoreAllMocks());

describe('meal events on Google (stubbed Calendar API)', () => {
  it('does nothing while the setting is off', async () => {
    const g = fakeCalendar();
    await dish(TODAY, 'dinner', 0, { text: 'Leftovers' });
    await syncMealSlots(ctx(), [DINNER]);
    expect(g.api()).toEqual([]);
    expect(await linksNow()).toEqual([]);
  });

  it('puts a dinner on the family calendar with its colour and key', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await recipe('rcp-rig', 'Rigatoni', '🍝', 10, 20);
    await dish(TODAY, 'dinner', 0, { recipe: 'rcp-rig' });
    await syncMealSlots(ctx(), [DINNER]);

    const [post] = g.writes();
    expect(post!.method).toBe('POST');
    expect(post!.url.pathname).toBe(CAL);
    expect(JSON.parse(post!.text)).toMatchObject({
      summary: '🍝 Rigatoni',
      colorId: '10',
      start: { dateTime: '2026-10-12T17:30:00-04:00', timeZone: 'America/Toronto' },
      end: { dateTime: '2026-10-12T18:00:00-04:00', timeZone: 'America/Toronto' },
      description: `Planned in the family dashboard: ${ORIGIN}/recipes/rcp-rig`,
      extendedProperties: { private: { fd_meal: '2026-10-12:dinner', fd_members: '' } },
    });
    const [link] = await linksNow();
    expect(link).toMatchObject({ date: TODAY, meal: 'dinner', calendar_id: 'family-cal', synced_at: expect.any(Number) });
    expect(link!.event_id).toBe('g1');
  });

  it('combines the dishes of one slot into one event, and updates it when they change', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await recipe('rcp-rig', 'Rigatoni', '🍝', 10, 20);
    await recipe('rcp-salad', 'Salad', '🥗', 2, 3);
    await dish(TODAY, 'dinner', 0, { recipe: 'rcp-rig' });
    await syncMealSlots(ctx(), [DINNER]);
    await dish(TODAY, 'dinner', 1, { recipe: 'rcp-salad' });
    await syncMealSlots(ctx(), [DINNER]);

    expect(g.writes().filter((s) => s.method === 'POST')).toHaveLength(1);
    const patch = g.writes().filter((s) => s.method === 'PATCH').at(-1)!;
    expect(JSON.parse(patch.text)).toMatchObject({ summary: '🍝 Rigatoni + 🥗 Salad' });
    expect(g.events.size).toBe(1);
    expect(await linksNow()).toHaveLength(1);
  });

  it('clears the event when the slot is emptied', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await dish(TODAY, 'dinner', 0, { text: 'Eat out' });
    await syncMealSlots(ctx(), [DINNER]);
    await db.delete(schema.mealEntries);
    await syncMealSlots(ctx(), [DINNER]);

    expect(g.writes().map((s) => s.method)).toEqual(['POST', 'DELETE']);
    expect(g.events.size).toBe(0);
    expect(await linksNow()).toEqual([]);
  });

  it('keeps the request working when Google refuses, and the cron retries the write', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await dish(TODAY, 'dinner', 0, { text: 'Leftovers' });
    g.fail.method = 'POST';
    await expect(syncMealSlots(ctx(), [DINNER])).resolves.toBeUndefined();
    expect(await linksNow()).toMatchObject([{ date: TODAY, meal: 'dinner', event_id: null, synced_at: null }]);

    g.fail.method = null;
    await syncMealsToCalendar(ctx());
    expect(g.events.size).toBe(1);
    expect(await linksNow()).toMatchObject([{ event_id: 'g1', synced_at: expect.any(Number) }]);
  });

  it('turning the setting off removes future events and keeps past ones', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await dish('2026-10-05', 'dinner', 0, { text: 'Pizza' });
    await dish(TODAY, 'dinner', 0, { text: 'Leftovers' });
    await syncMealSlots(ctx(), [{ date: '2026-10-05', meal: 'dinner' }, DINNER]);
    expect(g.events.size).toBe(2);

    await setSettings({ meals_to_calendar: false });
    const before = g.writes().length;
    await resyncMealsCalendar(ctx());

    expect(g.writes().slice(before).map((s) => s.method)).toEqual(['DELETE']);
    expect([...g.events.values()].map((e) => e.start)).toEqual([{ dateTime: '2026-10-05T17:30:00-04:00', timeZone: 'America/Toronto' }]);
    expect(await linksNow()).toMatchObject([{ date: '2026-10-05', meal: 'dinner', synced_at: expect.any(Number) }]);
  });

  it('turning the setting on backfills today and the next 14 days, for enabled slots only', async () => {
    const g = fakeCalendar();
    await dish(TODAY, 'dinner', 0, { text: 'Leftovers' });
    await dish('2026-10-26', 'dinner', 0, { text: 'Tacos' }); // today + 14: in the window
    await dish('2026-10-27', 'dinner', 0, { text: 'Soup' }); // today + 15: outside it
    await dish(TODAY, 'lunch', 0, { text: 'Wraps' }); // lunch is not an enabled slot
    await setSettings({ meals_to_calendar: true });
    await resyncMealsCalendar(ctx());

    const starts = g.writes().filter((s) => s.method === 'POST').map((s) => JSON.parse(s.text).start.dateTime);
    expect(starts.sort()).toEqual(['2026-10-12T17:30:00-04:00', '2026-10-26T17:30:00-04:00']);
  });

  it('a later change to the time moves future events, and a delete from Google is recreated', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await dish(TODAY, 'dinner', 0, { text: 'Leftovers' });
    await syncMealSlots(ctx(), [DINNER]);
    await setSettings({ meal_times: { breakfast: '07:30', lunch: '12:00', dinner: '18:00' } });
    await resyncMealsCalendar(ctx());
    expect(JSON.parse(g.writes().at(-1)!.text).start.dateTime).toBe('2026-10-12T18:00:00-04:00');

    g.events.clear(); // the event was deleted in Google
    await syncMealSlots(ctx(), [DINNER]);
    expect(g.events.size).toBe(1);
    expect(await linksNow()).toMatchObject([{ event_id: expect.any(String), synced_at: expect.any(Number) }]);
  });

  it('marks events with fd_meal as meals (kind and colour) and leaves other events alone', async () => {
    const g = fakeCalendar();
    await setSettings({ meals_to_calendar: true });
    await dish(TODAY, 'dinner', 0, { text: 'Leftovers' });
    await syncMealSlots(ctx(), [DINNER]);
    g.events.set('other', { id: 'other', summary: 'Dentist', start: { dateTime: '2026-10-12T09:00:00-04:00' }, end: { dateTime: '2026-10-12T10:00:00-04:00' } });

    const { events } = await new GoogleCalendarProvider(env, clock, household).listRange(TODAY, TODAY);
    const meal = events.find((e) => e.title === 'Leftovers')!;
    expect(meal).toMatchObject({ kind: 'meal', meal_slot: { date: TODAY, meal: 'dinner' }, color: '10', member_ids: [], start: '2026-10-12T17:30:00-04:00' });
    const other = events.find((e) => e.title === 'Dentist')!;
    expect(other).not.toHaveProperty('kind');
    expect(other).not.toHaveProperty('color');
  });
});

describe('meal events through the routes (mock calendar)', () => {
  let as: SignedIn;
  beforeEach(async () => {
    as = await signedInRequest('morgan');
  });

  const dayEvents = async () =>
    (await as.json<CalendarEventsResponse>(await as.get(`/api/calendar/events?from=${TODAY}&to=${TODAY}`))).events;

  it('exposes the meal settings and the mock calendar flag on the household', async () => {
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.mockCalendar).toBe(true);
    expect(h.mealsCalendar).toEqual({ enabled: false, slots: ['dinner'], times: { breakfast: '07:30', lunch: '12:00', dinner: '17:30' }, color: '10' });
  });

  it('saves settings through PATCH and rejects bad values', async () => {
    expect((await as.patch('/api/household', { meals_to_calendar: true, meals_color: '3' })).status).toBe(200);
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.mealsCalendar).toMatchObject({ enabled: true, color: '3' });
    expect((await as.patch('/api/household', { meals_calendar_slots: ['dinner', 'breakfast'] })).status).toBe(200);
    const slots = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(slots.mealsCalendar?.slots).toEqual(['breakfast', 'dinner']);
    expect((await as.patch('/api/household', { meals_color: '12' })).status).toBe(400);
    expect((await as.patch('/api/household', { meals_calendar_slots: ['brunch'] })).status).toBe(400);
    expect((await as.patch('/api/household', { meal_times: { breakfast: '7:30', lunch: '12:00', dinner: '17:30' } })).status).toBe(400);
  });

  it('shows a planned dinner on the calendar as a meal, and two dishes as one event', async () => {
    await recipe('rcp-fajitas', 'Fajitas', '🌮', 10, 25);
    expect((await as.patch('/api/household', { meals_to_calendar: true })).status).toBe(200);
    await as.put(`/api/meals/${TODAY}/dinner`, { recipe_id: 'rcp-fajitas' });
    await as.put(`/api/meals/${TODAY}/dinner`, { free_text: 'Salad', append: true });
    await as.put(`/api/meals/${TODAY}/lunch`, { free_text: 'Wraps' });

    const events = await dayEvents();
    expect(events.filter((e) => e.kind === 'meal')).toEqual([
      expect.objectContaining({ title: '🌮 Fajitas + Salad', color: '10', member_ids: [], start: '2026-10-12T17:30:00-04:00', end: '2026-10-12T18:05:00-04:00' }),
    ]);
  });

  it('names the slot of a meal event and refuses to edit or delete it as an event', async () => {
    await as.patch('/api/household', { meals_to_calendar: true });
    await as.put(`/api/meals/${TODAY}/dinner`, { free_text: 'Soup' });
    const meal = (await dayEvents()).find((e) => e.kind === 'meal')!;
    expect(meal.meal_slot).toEqual({ date: TODAY, meal: 'dinner' });

    const url = `/api/calendar/events/${encodeURIComponent(meal.id)}`;
    expect((await as.patch(url, { title: 'Nope' })).status).toBe(403);
    expect((await as.del(url)).status).toBe(403);
    expect((await dayEvents()).find((e) => e.id === meal.id)?.title).toBe(meal.title);
  });

  it('keeps the meal request successful when Google refuses the write', async () => {
    // the same route, with the provider the production config uses: the household app runs with Google as its calendar
    const g = fakeCalendar();
    g.fail.method = 'POST';
    await recipe('rcp-tacos', 'Tacos', '🌯', 10, 10);
    await as.patch('/api/household', { meals_to_calendar: true });
    const onGoogle = requestsWith(as.cookie, householdSend({ CALENDAR_PROVIDER: 'google' }));
    const res = await onGoogle.put(`/api/meals/${TODAY}/dinner`, { recipe_id: 'rcp-tacos' });
    expect(res.status).toBe(201);
    expect(g.writes().some((s) => s.method === 'POST')).toBe(true);
    expect(await linksNow()).toMatchObject([{ date: TODAY, meal: 'dinner', synced_at: null }]);
  });
});
