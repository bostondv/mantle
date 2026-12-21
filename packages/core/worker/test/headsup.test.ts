import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Recipe, TodayResponse } from '@fd/shared';
import { getDb } from '../src/db/index.ts';
import { ingredients, mealEntries, recipes, steps } from '../src/db/schema.ts';
import { detectHeadsUp, normaliseHeadsUp } from '../src/meals/headsup.ts';
import { headsUpReminders, reminderOpens, type PlannedHeadsUp } from '../src/today/headsup.ts';
import { zonedToInstant } from '../src/lib/time.ts';
import { env, signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import { seedMeals } from './meals-seed.ts';

beforeAll(async () => {
  await seedMeals();
});

const detect = (...steps: string[]) => detectHeadsUp([], steps);

describe('detectHeadsUp', () => {
  it('finds a marinade and its wait', () => {
    expect(detect('Add the chicken and marinate in the fridge for 24 hours.')).toEqual([{ text: 'Marinate for 24 hours', kind: 'marinate', lead_minutes: 1440 }]);
    expect(detect('Marinate overnight.')).toEqual([{ text: 'Marinate overnight', kind: 'marinate', lead_minutes: 720 }]);
    expect(detect('Marinate for at least 4 hours, up to 24 hours.')).toEqual([{ text: 'Marinate for at least 4 hours', kind: 'marinate', lead_minutes: 240 }]);
    expect(detect('Let the steak marinade for 2-3 hours.')[0]).toMatchObject({ kind: 'marinate', lead_minutes: 180 });
  });

  it('finds soaking and brining, in steps and in ingredient lines', () => {
    expect(detect('Soak the beans overnight in cold water.')).toEqual([{ text: 'Soak overnight', kind: 'soak', lead_minutes: 720 }]);
    expect(detectHeadsUp([{ raw: '1 cup dried chickpeas, soaked overnight' }], [])).toEqual([{ text: 'Soak overnight', kind: 'soak', lead_minutes: 720 }]);
    expect(detect('Brine the pork for 12 hours.')).toEqual([{ text: 'Brine for 12 hours', kind: 'soak', lead_minutes: 720 }]);
  });

  it('finds chilling, rising, thawing and resting', () => {
    expect(detect('Refrigerate for at least 2 hours until set.')).toEqual([{ text: 'Chill for at least 2 hours', kind: 'chill', lead_minutes: 120 }]);
    expect(detect('Chill the dough overnight.')[0]).toMatchObject({ kind: 'chill', lead_minutes: 720 });
    expect(detect('Cover and let rise for 1 to 2 hours until doubled.')).toEqual([{ text: 'Let rise for 2 hours', kind: 'rise', lead_minutes: 120 }]);
    expect(detect('Thaw the turkey in the fridge for 2 days.')).toEqual([{ text: 'Thaw for 2 days', kind: 'thaw', lead_minutes: 2880 }]);
    expect(detect('Thaw the shrimp in the fridge.')).toEqual([{ text: 'Thaw in the fridge ahead of time', kind: 'thaw', lead_minutes: null }]);
    expect(detect('Let the roast rest for 1 hour at room temperature.')[0]).toMatchObject({ kind: 'rest', lead_minutes: 60 });
  });

  it('finds make-ahead components', () => {
    expect(detect('Make the sauce the day before and chill.')[0]).toMatchObject({ kind: 'make_ahead', lead_minutes: 1440 });
    expect(detect('This is a great make-ahead dish.')[0]).toMatchObject({ kind: 'make_ahead', lead_minutes: null });
  });

  it('ignores short waits, cooking times and storage advice', () => {
    expect(detect('Let rest for 10 minutes.', 'Simmer for 3 hours.', 'Bake for 45 minutes.', 'Rest 5 min before slicing.')).toEqual([]);
    expect(detect('Store leftovers in the fridge for 3 days.', 'Refrigerate leftovers for up to 4 days.')).toEqual([]);
    expect(detectHeadsUp([{ raw: '1 lb frozen shrimp, thawed' }, { raw: '1 cup olive brine' }], [])).toEqual([]);
  });

  it('keeps one item per kind (longest wait) and at most five, longest first', () => {
    const r = detect('Marinate for 2 hours.', 'Marinate for 8 hours.');
    expect(r).toEqual([{ text: 'Marinate for 8 hours', kind: 'marinate', lead_minutes: 480 }]);
    const many = detect('Marinate 1 hour.', 'Soak 2 hours.', 'Thaw 3 hours.', 'Let rise 4 hours.', 'Chill 5 hours.', 'Rest 6 hours.', 'Make it the day before.');
    expect(many).toHaveLength(5);
    expect(many.map((m) => m.lead_minutes)).toEqual([1440, 360, 300, 240, 180]);
  });
});

describe('normaliseHeadsUp', () => {
  it('works out kind and lead time from text alone, keeps given ones, tidies', () => {
    expect(normaliseHeadsUp([{ text: '  Soak beans   overnight ' }, { text: 'Buy fresh dill' }, { text: 'Custom', kind: 'rest', lead_minutes: 90.4 }, { text: 'soak beans overnight' }, { text: ' ' }]))
      .toEqual([
        { text: 'Soak beans overnight', kind: 'soak', lead_minutes: 720 },
        { text: 'Buy fresh dill', kind: 'other', lead_minutes: null },
        { text: 'Custom', kind: 'rest', lead_minutes: 90 },
      ]);
  });
});

describe('recipe heads_up on create, patch and read', () => {
  let as: SignedIn;
  beforeAll(async () => {
    as = await signedInRequest('morgan');
  });

  it('is worked out from the steps on create when absent, and kept as given when present', async () => {
    const auto = await as.json<Recipe>(await as.post('/api/recipes', { title: 'Soup', steps: ['Soak the lentils overnight.', 'Simmer 30 minutes.'] }));
    expect(auto.heads_up).toEqual([{ text: 'Soak overnight', kind: 'soak', lead_minutes: 720 }]);

    const given = await as.json<Recipe>(await as.post('/api/recipes', { title: 'Soup 2', steps: ['Soak the lentils overnight.'], heads_up: [{ text: 'Plan ahead: buy dried lentils' }] }));
    expect(given.heads_up).toEqual([{ text: 'Plan ahead: buy dried lentils', kind: 'other', lead_minutes: null }]);

    const none = await as.json<Recipe>(await as.post('/api/recipes', { title: 'Soup 3', steps: ['Soak the lentils overnight.'], heads_up: [] }));
    expect(none.heads_up).toEqual([]);
  });

  it('PATCH replaces the list, infers from edited text and keeps kind and lead when sent', async () => {
    const r = await as.json<Recipe>(await as.post('/api/recipes', { title: 'Wings', steps: ['Cook.'] }));
    expect(r.heads_up).toEqual([]);
    const p1 = await as.json<Recipe>(await as.patch(`/api/recipes/${r.id}`, { heads_up: [{ text: 'Marinate the wings for 24 hours' }] }));
    expect(p1.heads_up).toEqual([{ text: 'Marinate the wings for 24 hours', kind: 'marinate', lead_minutes: 1440 }]);
    const p2 = await as.json<Recipe>(await as.patch(`/api/recipes/${r.id}`, { heads_up: [p1.heads_up[0]!, { text: 'Thaw the wings overnight' }] }));
    expect(p2.heads_up.map((h) => [h.kind, h.lead_minutes])).toEqual([['marinate', 1440], ['thaw', 720]]);
    const p3 = await as.json<Recipe>(await as.patch(`/api/recipes/${r.id}`, { title: 'Wings!' }));
    expect(p3.heads_up).toHaveLength(2); // untouched by other edits
    const p4 = await as.json<Recipe>(await as.patch(`/api/recipes/${r.id}`, { heads_up: [] }));
    expect(p4.heads_up).toEqual([]);
  });

  it('validates the list', async () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ text: `Soak ${i + 1} hours` }));
    expect((await as.post('/api/recipes', { title: 'X', heads_up: six })).status).toBe(400);
    expect((await as.post('/api/recipes', { title: 'X', heads_up: [{ text: 'x'.repeat(121) }] })).status).toBe(400);
    expect((await as.post('/api/recipes', { title: 'X', heads_up: [{ text: 'ok', kind: 'bogus' }] })).status).toBe(400);
  });

  it('works out a never-computed list on read and stores it; an empty list stays empty', async () => {
    const db = getDb(env.DB);
    const base = { source_url: null, source_site: null, photo_key: null, emoji: null, servings: 4, yield_text: null, prep_minutes: null, cook_minutes: null, tags: [], favourite: false, notes: null, created_by: null, created_at: 1, updated_at: 1 };
    await db.insert(recipes).values([{ ...base, id: 'old-1', title: 'Old marinade' }, { ...base, id: 'old-2', title: 'Old computed', heads_up: [] }]);
    for (const id of ['old-1', 'old-2']) await db.insert(steps).values({ recipe_id: id, position: 0, text: 'Marinate the chicken for 8 hours.' });
    await db.insert(ingredients).values({ recipe_id: 'old-1', position: 0, raw: '1 chicken' });

    const a = await as.json<Recipe>(await as.get('/api/recipes/old-1'));
    expect(a.heads_up).toEqual([{ text: 'Marinate for 8 hours', kind: 'marinate', lead_minutes: 480 }]);
    const row = await db.select().from(recipes).where(eq(recipes.id, 'old-1')).get();
    expect(row?.heads_up).toEqual(a.heads_up);
    expect(row?.updated_at).toBe(1); // not an edit

    expect((await as.json<Recipe>(await as.get('/api/recipes/old-2'))).heads_up).toEqual([]);
  });
});

// ---- Today reminders -----------------------------------------------------------------------------------------------

const TZ = 'America/Toronto';
const at = (day: string, hh: number, mm = 0) => zonedToInstant(day, hh, mm, TZ);
const planned = (over: Partial<PlannedHeadsUp> & Pick<PlannedHeadsUp, 'items'>): PlannedHeadsUp => ({
  entry_id: 'e1', date: '2026-10-13', meal: 'dinner', recipe_id: 'r1', recipe_title: 'Chicken', ...over,
});
const marinade = { text: 'Marinate for 24 hours', kind: 'marinate', lead_minutes: 1440 } as const;

describe('headsUpReminders', () => {
  const p = [planned({ items: [marinade] })]; // dinner Tue 18:00 (default slot) -> start Mon 18:00
  const times = {};

  it('shows from the evening before until the start time passes (zone-aware)', () => {
    const start = at('2026-10-12', 18);
    expect(reminderOpens(start, TZ)).toBe(at('2026-10-11', 18));
    expect(headsUpReminders(p, at('2026-10-11', 17, 59), TZ, times)).toEqual([]);
    const inside = headsUpReminders(p, at('2026-10-12', 15, 20), TZ, times);
    expect(inside).toEqual([{ entry_id: 'e1', recipe_id: 'r1', recipe_title: 'Chicken', date: '2026-10-13', meal: 'dinner', text: 'Marinate for 24 hours', kind: 'marinate', lead_minutes: 1440, start_at: start }]);
    expect(headsUpReminders(p, start - 1, TZ, times)).toHaveLength(1);
    expect(headsUpReminders(p, start, TZ, times)).toEqual([]);
    expect(headsUpReminders(p, at('2026-10-12', 20), TZ, times)).toEqual([]);
  });

  it('overnight prep for a breakfast: opens the evening before, 12 hours ahead at most', () => {
    const oats = [planned({ date: '2026-10-15', meal: 'breakfast', items: [{ text: 'Chill overnight', kind: 'chill', lead_minutes: 720 }] })];
    // breakfast Thu 08:00 -> start Wed 20:00; the evening before is Tue 18:00, but nothing shows over 24 hours ahead
    const start = at('2026-10-14', 20);
    expect(reminderOpens(start, TZ)).toBe(at('2026-10-13', 20));
    expect(headsUpReminders(oats, at('2026-10-13', 19, 59), TZ, times)).toEqual([]);
    expect(headsUpReminders(oats, at('2026-10-13', 20), TZ, times)).toHaveLength(1);
    expect(headsUpReminders(oats, start, TZ, times)).toEqual([]);
    // a start at 06:00: the evening before is 12 hours ahead
    expect(reminderOpens(at('2026-10-14', 6), TZ)).toBe(at('2026-10-13', 18));
  });

  it('uses the household meal time over the default slot time', () => {
    const soak = [planned({ date: '2026-10-13', meal: 'dinner', items: [{ text: 'Soak beans for 6 hours', kind: 'soak', lead_minutes: 360 }] })];
    expect(headsUpReminders(soak, at('2026-10-13', 10, 59), TZ, {})[0]?.start_at).toBe(at('2026-10-13', 12));
    expect(headsUpReminders(soak, at('2026-10-13', 10, 59), TZ, { dinner: '17:00' })[0]?.start_at).toBe(at('2026-10-13', 11));
    expect(headsUpReminders(soak, at('2026-10-13', 11, 30), TZ, { dinner: '17:00' })).toEqual([]);
    expect(headsUpReminders(soak, at('2026-10-13', 11, 30), TZ, {})).toHaveLength(1);
  });

  it('skips short or unknown leads, and sorts by start', () => {
    const items = [
      { text: 'Chill for 2 hours', kind: 'chill', lead_minutes: 120 },
      { text: 'Plan ahead', kind: 'other', lead_minutes: null },
      { text: 'Soak for 4 hours', kind: 'soak', lead_minutes: 240 },
      marinade,
    ] as const;
    const day = [planned({ items: [...items] })];
    expect(headsUpReminders(day, at('2026-10-12', 15, 20), TZ, times).map((x) => x.text)).toEqual(['Marinate for 24 hours']);
    expect(headsUpReminders(day, at('2026-10-12', 18, 30), TZ, times).map((x) => x.text)).toEqual(['Soak for 4 hours']);
    const two = [planned({ items: [marinade, { text: 'Brine for 30 hours', kind: 'soak', lead_minutes: 1800 }] })];
    expect(headsUpReminders(two, at('2026-10-11', 20), TZ, times).map((x) => x.text)).toEqual(['Brine for 30 hours', 'Marinate for 24 hours']);
  });
});

describe('GET /api/today heads_up (clock fixed to Mon 2026-10-12 15:20)', () => {
  // the Now card features prep (as its headline, or as a heads-up line) and it is de-duped out of heads_up; an unfeatured one stays in heads_up for the timeline
  const prepOf = (b: TodayResponse) => [...(b.now.kind === 'prep' ? [b.now] : []), ...b.now.lines.filter((l) => l.tone === 'prep' && l.href === '/recipes/rcp-glazed-chicken'), ...b.heads_up.filter((h) => h.recipe_id === 'rcp-glazed-chicken')];

  it('flags the 24-hour marinade planned for Tuesday dinner', async () => {
    const as = await signedInRequest('morgan');
    const body = await as.json<TodayResponse>(await as.get('/api/today'));
    expect(prepOf(body)).toHaveLength(1);
    expect(body.heads_up).toEqual([]); // featured on the Now card, so not repeated in the timeline
    expect(body.now).toMatchObject({ kind: 'prep', title: 'Marinate the chicken for 24 hours' }); // nothing else is going on in this test's calendar
  });

  it('drops it once that meal is cooked, and finds recipes whose list was never computed', async () => {
    const db = getDb(env.DB);
    const as = await signedInRequest('morgan');
    await db.update(recipes).set({ heads_up: null }).where(eq(recipes.id, 'rcp-glazed-chicken'));
    expect(prepOf(await as.json<TodayResponse>(await as.get('/api/today')))).toHaveLength(1);
    await db.update(mealEntries).set({ cooked_at: 1 }).where(eq(mealEntries.id, 'me-2026-10-13-dinner-glazed-chicken'));
    expect(prepOf(await as.json<TodayResponse>(await as.get('/api/today')))).toEqual([]);
  });

  it('treats a malformed stored value as never computed: no 500, recomputed on read', async () => {
    const as = await signedInRequest('morgan');
    const db = getDb(env.DB);
    const base = { source_url: null, source_site: null, photo_key: null, emoji: null, servings: 4, yield_text: null, prep_minutes: null, cook_minutes: null, tags: [], favourite: false, notes: null, created_by: null, created_at: 1, updated_at: 1 };
    await db.insert(recipes).values({ ...base, id: 'bad-1', title: 'Bad value' });
    await db.insert(steps).values({ recipe_id: 'bad-1', position: 0, text: 'Soak the beans overnight.' });
    await env.DB.prepare("UPDATE recipes SET heads_up = 'heads_up' WHERE id = 'bad-1'").run();
    const r = await as.json<Recipe>(await as.get('/api/recipes/bad-1'));
    expect(r.heads_up).toEqual([{ text: 'Soak overnight', kind: 'soak', lead_minutes: 720 }]);
    const row = await db.select().from(recipes).where(eq(recipes.id, 'bad-1')).get();
    expect(row?.heads_up).toEqual(r.heads_up);
    expect((await as.get('/api/today')).status).toBe(200);
  });
});
