import type { MealType, MealsCalendarSettings } from '@fd/shared';

/** Planned meals on the family calendar: the settings row in its app form (household_settings, meals_* and meal_times). */

export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner'] as const satisfies readonly MealType[];

/** Google's event colours, by colorId. Ids are the strings Google uses. */
export const MEAL_COLOR_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] as const;

export const DEFAULT_MEAL_TIMES: Record<MealType, string> = { breakfast: '07:30', lunch: '12:00', dinner: '17:30' };

interface MealsRow {
  meals_to_calendar: boolean;
  meals_calendar_slots: MealType[];
  meal_times: Record<MealType, string>;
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
