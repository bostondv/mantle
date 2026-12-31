import type { HeadsUpItem, MealType, TodayHeadsUp } from '@fd/shared';
import { and, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { mealEntries, recipes } from '../db/schema.ts';
import { addDays, dayOf, zonedToInstant } from '../lib/time.ts';
import { headsUpOf } from '../meals/store.ts';

/**
 * Today's "start the prep" reminders: a planned meal whose recipe has advance prep of 4 hours or more is flagged from
 * the evening before the prep must start (but never more than a day ahead) until that moment passes.
 */

/** Used for a slot the household has no time for. */
export const DEFAULT_SLOT_TIMES: Record<MealType, string> = { breakfast: '08:00', lunch: '12:00', dinner: '18:00', other: '12:00' };
/** Shorter waits are not worth a reminder (they are still on the recipe). */
export const MIN_REMINDER_LEAD = 240;
/** Prep that must start more than this long before the meal is not reminded. */
const MAX_LEAD = 7 * 1440;
const HOUR = 3_600_000;
const EVENING = 18;
const MAX_SHOWN = 4;

export interface PlannedHeadsUp {
  entry_id: string;
  date: string;
  meal: MealType;
  recipe_id: string;
  recipe_title: string;
  items: HeadsUpItem[];
}

const clock = (hhmm: string | undefined, fallback: string): [number, number] => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '') ?? /^(\d{1,2}):(\d{2})$/.exec(fallback)!;
  return [Number(m[1]), Number(m[2])];
};

/** When the reminder for prep starting at `start` first shows: the evening before, or 12 hours ahead if that is earlier, but never over 24 hours ahead. */
export function reminderOpens(start: number, tz: string): number {
  const evening = zonedToInstant(addDays(dayOf(start, tz), -1), EVENING, 0, tz);
  return Math.max(Math.min(evening, start - 12 * HOUR), start - 24 * HOUR);
}

/** Reminders showing at `now`, earliest start first. `times` are the household's 'HH:MM' meal times. */
export function headsUpReminders(planned: PlannedHeadsUp[], now: number, tz: string, times: Partial<Record<MealType, string>> = {}): TodayHeadsUp[] {
  const out: TodayHeadsUp[] = [];
  for (const p of planned) {
    const [hh, mm] = clock(times[p.meal], DEFAULT_SLOT_TIMES[p.meal]);
    const meal_at = zonedToInstant(p.date, hh, mm, tz);
    for (const it of p.items) {
      if (it.lead_minutes === null || it.lead_minutes < MIN_REMINDER_LEAD || it.lead_minutes > MAX_LEAD) continue;
      const start_at = meal_at - it.lead_minutes * 60_000;
      if (now >= start_at || now < reminderOpens(start_at, tz)) continue;
      out.push({
        entry_id: p.entry_id, recipe_id: p.recipe_id, recipe_title: p.recipe_title, date: p.date, meal: p.meal,
        text: it.text, kind: it.kind, lead_minutes: it.lead_minutes, start_at,
      });
    }
  }
  return out.sort((a, b) => a.start_at - b.start_at || a.recipe_title.localeCompare(b.recipe_title)).slice(0, MAX_SHOWN);
}

/** Meals on a day from `from` to `to` that are not cooked yet and have a recipe with heads-ups. */
export async function plannedHeadsUp(db: Db, from: string, to: string): Promise<PlannedHeadsUp[]> {
  const rows = await db
    .select({ id: mealEntries.id, date: mealEntries.date, meal: mealEntries.meal, recipe_id: mealEntries.recipe_id })
    .from(mealEntries)
    .where(and(sql`${mealEntries.date} >= ${from}`, sql`${mealEntries.date} <= ${to}`, isNotNull(mealEntries.recipe_id), isNull(mealEntries.cooked_at)))
    .all();
  const ids = [...new Set(rows.map((r) => r.recipe_id!))];
  if (!ids.length) return [];
  const [heads, titles] = await Promise.all([
    headsUpOf(db, ids),
    db.select({ id: recipes.id, title: recipes.title }).from(recipes).where(inArray(recipes.id, ids)).all(),
  ]);
  const title = new Map(titles.map((t) => [t.id, t.title]));
  return rows.flatMap((r) => {
    const items = heads.get(r.recipe_id!)?.filter((i) => i.lead_minutes !== null && i.lead_minutes >= MIN_REMINDER_LEAD) ?? [];
    return items.length
      ? [{ entry_id: r.id, date: r.date, meal: r.meal, recipe_id: r.recipe_id!, recipe_title: title.get(r.recipe_id!) ?? '', items }]
      : [];
  });
}

/** The reminders for the Today response. Meals more than a week out cannot be due, so only the coming days are read. */
export async function todayHeadsUp(db: Db, now: number, tz: string, times: Partial<Record<MealType, string>>): Promise<TodayHeadsUp[]> {
  const day = dayOf(now, tz);
  return headsUpReminders(await plannedHeadsUp(db, day, addDays(day, 9)), now, tz, times);
}
