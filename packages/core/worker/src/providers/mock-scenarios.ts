import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { mealEntries, mockCalendarEvents } from '../db/schema.ts';
import { decodeEventId, eventMaster } from '../calendar/ids.ts';
import type { CalendarProvider } from './types.ts';

/**
 * Named, deterministic data scenarios for tests and visual checks (ENV=local only; applied through POST /api/test/state).
 * THE one place they are defined. A scenario only REMOVES rows from the seeded mock data and reports what it removed, so
 * resetting puts the rows back exactly (no re-seed). Add a scenario by adding an entry here.
 */
export interface Removed {
  mock_calendar_events: Array<typeof mockCalendarEvents.$inferSelect>;
  meal_entries: Array<typeof mealEntries.$inferSelect>;
  /** rows whose cooked_at a scenario cleared: put back by id */
  cooked: Array<{ id: string; cooked_at: number | null }>;
}
export const emptyRemoved = (): Removed => ({ mock_calendar_events: [], meal_entries: [], cooked: [] });

interface Ctx {
  db: Db;
  calendar: CalendarProvider;
  /** the app's today ('YYYY-MM-DD' in the household zone) at the clock the state sets */
  today: string;
}

const SCENARIOS = {
  'no-dinner': {
    description: "Tonight's dinner is not planned (the meal plan has no dinner for today).",
    async apply({ db, today }: Ctx): Promise<Partial<Removed>> {
      const rows = await db.select().from(mealEntries).where(and(eq(mealEntries.date, today), eq(mealEntries.meal, 'dinner'))).all();
      await db.delete(mealEntries).where(and(eq(mealEntries.date, today), eq(mealEntries.meal, 'dinner')));
      return { meal_entries: rows };
    },
  },
  'uncooked': {
    description: "Tonight's dinner has not been cooked yet (cooking in an earlier test marks it cooked for the day).",
    async apply({ db, today }: Ctx): Promise<Partial<Removed>> {
      const rows = await db.select().from(mealEntries).where(and(eq(mealEntries.date, today), eq(mealEntries.meal, 'dinner'))).all();
      await db.update(mealEntries).set({ cooked_at: null }).where(and(eq(mealEntries.date, today), eq(mealEntries.meal, 'dinner')));
      return { cooked: rows.filter((r) => r.cooked_at != null).map((r) => ({ id: r.id, cooked_at: r.cooked_at })) };
    },
  },
  'no-meals': {
    description: 'No meal is planned on any day.',
    async apply({ db }: Ctx): Promise<Partial<Removed>> {
      const rows = await db.select().from(mealEntries).all();
      await db.delete(mealEntries);
      return { meal_entries: rows };
    },
  },
  'host-notice': {
    description: 'A host notice category for the primary adult is declared (routes/test.ts TEST_NOTICE). Changes no data.',
    async apply(_ctx: Ctx): Promise<Partial<Removed>> {
      return {};
    },
  },
  'empty-day': {
    description: 'Nothing on the calendar today: every event (and series) that shows today is removed.',
    async apply({ db, calendar, today }: Ctx): Promise<Partial<Removed>> {
      const { events } = await calendar.listRange(today, today);
      const ids = [...new Set(events.map((e) => decodeEventId(e.id)).filter((r) => !!r).map((r) => eventMaster(r!.eventId)))];
      if (!ids.length) return {};
      const rows = await db.select().from(mockCalendarEvents).where(inArray(mockCalendarEvents.id, ids)).all();
      await db.delete(mockCalendarEvents).where(inArray(mockCalendarEvents.id, ids));
      return { mock_calendar_events: rows };
    },
  },
};

export type ScenarioName = keyof typeof SCENARIOS;
export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[];
export const scenarioInfo = () => Object.fromEntries(SCENARIO_NAMES.map((n) => [n, SCENARIOS[n].description]));
export const isScenario = (n: string): n is ScenarioName => n in SCENARIOS;

export async function applyScenario(name: ScenarioName, ctx: Ctx): Promise<Partial<Removed>> {
  return SCENARIOS[name].apply(ctx);
}

/** Puts removed rows back (rows that exist again are left alone). */
export async function restoreRemoved(db: Db, removed: Removed): Promise<void> {
  for (const r of removed.mock_calendar_events) await db.insert(mockCalendarEvents).values(r).onConflictDoNothing();
  for (const r of removed.meal_entries) await db.insert(mealEntries).values(r).onConflictDoNothing();
  for (const r of removed.cooked) await db.update(mealEntries).set({ cooked_at: r.cooked_at }).where(eq(mealEntries.id, r.id));
}
