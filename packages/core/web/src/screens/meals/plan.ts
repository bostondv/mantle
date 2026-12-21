// Writes to the meal plan, shared by the Meals screen, the add menu, the recipe picker and "Add to meal plan".
// Every write is optimistic where the result is known up front and refreshes the week it touched.
import type { MealEntry, MealsResponse, MealType, SetMealRequest } from '@fd/shared';
import { toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, peek } from '../../data.ts';
import { dayLabel, MEAL_LABEL, weekKey, weekStart } from './weeks.ts';

/**
 * The day the phone's Meals list scrolls to when it opens next: the meal just viewed (Back) or just planned from the
 * Recipes picker. Read once and cleared by the list.
 */
let returnDay: string | null = null;
export const setReturnDay = (day: string | null) => {
  returnDay = day;
};
export const takeReturnDay = (): string | null => {
  const d = returnDay;
  returnDay = null;
  return d;
};

export type Dish = { recipe_id: string; servings?: number | null } | { free_text: string };

/** Adds a dish after the ones already in the slot (a new dish when the slot is empty). Resolves to the saved entry. */
export async function addDish(date: string, meal: MealType, dish: Dish, opts: { added_by?: string | null; optimistic?: boolean } = {}): Promise<MealEntry> {
  const key = weekKey(weekStart(date));
  const cur = peek<MealsResponse>(key);
  const position = (cur?.entries ?? []).filter((e) => e.date === date && e.meal === meal).reduce((n, e) => Math.max(n, e.position + 1), 0);
  const text = 'free_text' in dish ? dish.free_text : '';
  const tmp: MealEntry = {
    id: `tmp-${date}-${meal}-${position}`, date, meal, position, recipe_id: null, free_text: text, title: text, photo_url: null, emoji: null,
    servings: null, cooked_at: null, added_by: null, total_minutes: null, recipe_servings: null, tags: [], favourite: false,
  };
  const body: SetMealRequest = { ...dish, append: true, ...(opts.added_by ? { added_by: opts.added_by } : {}) };
  return mutate<MealEntry, MealsResponse>({
    // only free text can be drawn before the answer (a recipe needs its photo and times)
    optimistic: opts.optimistic !== false && text && cur ? { [key]: (c) => (c ? { ...c, entries: [...c.entries, tmp] } : (c as never)) } : {},
    request: () => api.put<MealEntry>(`/api/meals/${date}/${meal}`, body),
    invalidate: [key, '/api/today'],
  });
}

/** Replaces the text of a free-text dish in place. */
export function saveText(e: MealEntry, text: string): Promise<MealEntry> {
  const key = weekKey(weekStart(e.date));
  return mutate<MealEntry, MealsResponse>({
    optimistic: { [key]: (c) => (c ? { ...c, entries: c.entries.map((x) => (x.id === e.id ? { ...x, free_text: text, title: text } : x)) } : (c as never)) },
    request: () => api.put<MealEntry>(`/api/meals/${e.date}/${e.meal}`, { free_text: text, position: e.position }),
    invalidate: [key, '/api/today'],
  });
}

/** Takes a dish off the plan at once, with a toast that puts it back. */
export async function removeDish(e: MealEntry): Promise<void> {
  const key = weekKey(weekStart(e.date));
  try {
    await mutate<unknown, MealsResponse>({
      optimistic: { [key]: (c) => (c ? { ...c, entries: c.entries.filter((x) => x.id !== e.id) } : (c as never)) },
      request: () => api.del(`/api/meals/${e.date}/${e.meal}?position=${e.position}`),
      invalidate: [key, '/api/today'],
    });
  } catch {
    toast("Couldn't remove that. Try again.", { kind: 'error' });
    return;
  }
  const undo = async () => {
    const body: SetMealRequest = e.recipe_id ? { recipe_id: e.recipe_id, servings: e.servings, position: e.position } : { free_text: e.free_text ?? e.title, position: e.position };
    try {
      await mutate({ request: () => api.put(`/api/meals/${e.date}/${e.meal}`, body), invalidate: [key, '/api/today'] });
    } catch {
      toast("Couldn't put that back. Try again.", { kind: 'error' });
    }
  };
  toast(`Removed ${e.title} from ${dayLabel(e.date)} ${MEAL_LABEL[e.meal].toLowerCase()}`, { action: { label: 'Undo', onClick: () => void undo() } });
}
