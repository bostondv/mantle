import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CalendarEvent } from '@fd/shared';
import { decodeEventId } from '../src/calendar/ids.ts';
import { getDb, schema } from '../src/db/index.ts';
import { calendarEvents } from '../src/db/schema.ts';
import { loadHousehold } from '../src/household.ts';
import { syncMealSlots, type MealSyncContext, type SlotKey } from '../src/meals/calendar-sync.ts';
import { BuiltinCalendarProvider } from '../src/providers/builtin-calendar.ts';
import type { Providers } from '../src/providers/index.ts';
import { FixedClock } from '../src/providers/mock-misc.ts';
import { env } from './helpers.ts';

/**
 * Meal sync on the built-in calendar (a household with no Google): a planned dinner is a meal event there, with the colour
 * and key the sync writes (meals/calendar-sync.ts), moved when the plan changes and removed when the dish goes. The Google
 * path is in meal-calendar.test.ts.
 */
const db = getDb(env.DB);
const clock = new FixedClock('America/Toronto'); // Mon 2026-10-12 15:20 Toronto
const TODAY = '2026-10-12';
const DINNER: SlotKey = { date: TODAY, meal: 'dinner' };
const SETTINGS = {
  meals_to_calendar: true,
  meals_calendar_slots: ['dinner'] as ('breakfast' | 'lunch' | 'dinner')[],
  meal_times: { breakfast: '07:30', lunch: '12:00', dinner: '17:30' },
  meals_color: '10',
};

async function ctx(): Promise<MealSyncContext> {
  const household = await loadHousehold(db);
  if (!household) throw new Error('the test household is not set up');
  return {
    db,
    household,
    origin: env.PUBLIC_ORIGIN,
    providers: { clock, calendar: new BuiltinCalendarProvider(db, clock) } as unknown as Providers,
  };
}

/** The meal events the built-in calendar shows that day. */
async function mealsShown(): Promise<CalendarEvent[]> {
  const range = await new BuiltinCalendarProvider(db, clock).listRange(TODAY, TODAY);
  return range.events.filter((e) => e.kind === 'meal');
}

async function recipe(id: string, title: string) {
  await db.insert(schema.recipes).values({ id, title, emoji: 'P', prep_minutes: 10, cook_minutes: 20, tags: [], favourite: false, created_at: 1, updated_at: 1 });
}

/** The dinner of the day: a recipe, or free text when `recipe` is omitted. */
async function dinner(what: { recipe?: string; text?: string }) {
  await db.insert(schema.mealEntries).values({
    id: 'me-dinner-1',
    date: TODAY,
    meal: 'dinner',
    position: 0,
    recipe_id: what.recipe ?? null,
    free_text: what.recipe ? null : (what.text ?? 'Leftovers'),
    cooked_at: null,
    servings: null,
    added_by: null,
  });
}

beforeEach(async () => {
  await db.delete(schema.mealEventLinks);
  await db.delete(schema.mealEntries);
  await db.delete(schema.recipes);
  await db.delete(calendarEvents);
  await db.update(schema.householdSettings).set(SETTINGS).where(eq(schema.householdSettings.id, 1));
});

describe('meal events on the built-in calendar', () => {
  it('puts a planned dinner on the built-in calendar, with its colour and key', async () => {
    await recipe('rcp-rig', 'Rigatoni');
    await dinner({ recipe: 'rcp-rig' });
    await syncMealSlots(await ctx(), [DINNER]);

    const [link] = await db.select().from(schema.mealEventLinks).all();
    expect(link).toMatchObject({ date: TODAY, meal: 'dinner', calendar_id: 'builtin' });
    expect(link!.event_id).toEqual(expect.any(String));

    const shown = await mealsShown();
    expect(shown).toHaveLength(1);
    expect(decodeEventId(shown[0]!.id)?.calendarId).toBe('builtin');
    expect(shown[0]).toMatchObject({ kind: 'meal', color: '10', source: 'builtin' });
    expect(shown[0]!.title).toContain('Rigatoni');
  });

  it('moves the meal when the plan changes, and removes it when the dish goes', async () => {
    await recipe('rcp-rig', 'Rigatoni');
    await dinner({ recipe: 'rcp-rig' });
    await syncMealSlots(await ctx(), [DINNER]);

    await db.update(schema.mealEntries).set({ recipe_id: null, free_text: 'Tacos' }).where(eq(schema.mealEntries.date, TODAY));
    await syncMealSlots(await ctx(), [DINNER]);
    const moved = await mealsShown();
    expect(moved).toHaveLength(1);
    expect(moved[0]!.title).toContain('Tacos');

    await db.delete(schema.mealEntries);
    await syncMealSlots(await ctx(), [DINNER]);
    expect(await mealsShown()).toEqual([]);
  });
});
