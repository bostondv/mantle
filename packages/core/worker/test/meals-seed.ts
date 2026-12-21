/** Loads the recipe, meal and pantry fixtures into the test D1 (fresh per test file). Used by the meals-area tests. */
import { env } from './helpers.ts';
import type { HeadsUpItem } from '@fd/shared';
import { getDb } from '../src/db/index.ts';
import { ingredients, mealEntries, pantryStaples, recipes, steps } from '../src/db/schema.ts';
import mealsFx from '../../../../fixtures/meals.json';
import pantryFx from '../../../../fixtures/pantry.json';
import recipesFx from '../../../../fixtures/recipes.json';

export const fixtureRecipes = recipesFx.recipes;
export const fixtureMeals = mealsFx.meal_entries;

const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
const ms = (iso: string | null) => (iso ? Date.parse(iso) : null);

export async function seedMeals(): Promise<void> {
  const db = getDb(env.DB);
  for (const r of recipesFx.recipes) {
    await db.insert(recipes).values({ ...r, heads_up: r.heads_up as HeadsUpItem[] | undefined, created_at: Date.parse(r.created_at), updated_at: Date.parse(r.updated_at) });
  }
  for (const c of chunks(recipesFx.ingredients, 10)) await db.insert(ingredients).values(c.map((i) => ({ ...i })));
  for (const c of chunks(recipesFx.steps, 20)) await db.insert(steps).values(c.map((s) => ({ ...s })));
  for (const c of chunks(mealsFx.meal_entries, 10)) {
    await db.insert(mealEntries).values(c.map((m) => ({ ...m, meal: m.meal as 'breakfast' | 'lunch' | 'dinner', cooked_at: ms(m.cooked_at) })));
  }
  for (const c of chunks(pantryFx.pantry_staples, 50)) await db.insert(pantryStaples).values(c).onConflictDoNothing(); // the migrations already load the defaults
}

/** Expected cooked stats for a fixture recipe. */
export function cookedFromFixture(id: string) {
  const done = fixtureMeals.filter((m) => m.recipe_id === id && m.cooked_at);
  return { times: done.length, last: done.map((m) => m.date).sort().at(-1) ?? null };
}
