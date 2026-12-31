import type { MealsCalendarSettings, MealType, TimedMeal } from '@fd/shared';

/** Planned meals on the family calendar: the settings row in its app form (household_settings, meals_* and meal_times). */

/** The slots that have a time of day, so can go on the family calendar. */
export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner'] as const satisfies readonly TimedMeal[];
/** Every slot a dish can be planned in. */
export const PLAN_SLOTS = [...MEAL_SLOTS, 'other'] as const satisfies readonly MealType[];

/** Google's event colours, by colorId. Ids are the strings Google uses. */
export const MEAL_COLOR_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] as const;

export const DEFAULT_MEAL_TIMES: Record<TimedMeal, string> = { breakfast: '07:30', lunch: '12:00', dinner: '17:30' };

interface MealsRow {
  meals_to_calendar: boolean;
  meals_calendar_slots: TimedMeal[];
  meal_times: Record<TimedMeal, string>;
  meals_color: string;
}

/** The meal settings of a settings row, or the defaults when there is no row (the household is not set up). */
export function mealsCalendarOf(row: MealsRow | null | undefined): MealsCalendarSettings {
  return {
    enabled: row?.meals_to_calendar ?? false,
    slots: row?.meals_calendar_slots ?? ['dinner'],
    times: row?.meal_times ?? { ...DEFAULT_MEAL_TIMES },
    color: row?.meals_color ?? '10',
  };
}
