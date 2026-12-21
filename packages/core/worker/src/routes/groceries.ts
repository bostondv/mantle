import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { GroceryAddResponse, GroceryPreviewMeal, GroceryPreviewResponse } from '@fd/shared';
import type { AppEnv } from '../env.ts';
import { addDays, isDay, weekStart } from '../lib/time.ts';
import { combineGroceries, taskItemName } from '../meals/grocery.ts';
import type { ShopIngredient } from '../meals/grocery.ts';
import { itemsMatch, scaleFactor } from '../meals/ingredient.ts';
import { getRecipe, mealsInRange } from '../meals/store.ts';
import { ctxOf } from '../lists/ctx.ts';
import { addItem } from '../lists/items.ts';
import { groceryListIdOf, liveItems } from '../lists/store.ts';
import { loadPantry } from './pantry.ts';

/**
 * Sending ingredients to Groceries (plan section 5).
 *  - POST /api/groceries/preview { recipe_id, servings? } | { week, excluded_entry_ids? }  (GroceryPreviewResponse)
 *  - POST /api/groceries/add { lines: [{ title, for, keep? }] }  adds tasks to the grocery list (GroceryAddResponse: added, and skipped = left out as duplicates or already open on the list unless `keep`)
 * The list is the app list the household's grocery setting names (lists/store.ts), else the first live list of kind 'shopping'.
 * Lines are added as items of that list, pushed to its Google bindings like any other item.
 */
export const groceriesRoutes = new Hono<AppEnv>();

const groceryListId = (c: { var: AppEnv['Variables'] }) => groceryListIdOf(c.var.db, c.var.household);

const previewBody = z
  .object({
    recipe_id: z.string().min(1).max(60).optional(),
    week: z.string().refine(isDay).optional(),
    servings: z.number().int().min(1).max(1000).optional(),
    excluded_entry_ids: z.array(z.string().max(60)).max(200).optional(),
    exclude: z.array(z.string().max(60)).max(200).optional(),
  })
  .refine((b) => !!b.recipe_id !== !!b.week, { message: 'exactly one of recipe_id or week' });

groceriesRoutes.post('/preview', zValidator('json', previewBody), async (c) => {
  const b = c.req.valid('json');
  const { db, providers } = c.var;
  const now = providers.clock.now();
  const listId = await groceryListId(c);
  if (!listId) return c.json({ error: 'no_grocery_list' }, 409);

  const shop: ShopIngredient[] = [];
  const meals: GroceryPreviewMeal[] = [];
  const addRecipe = async (recipeId: string, servings: number | null, title?: string) => {
    const r = await getRecipe(db, now, recipeId);
    if (!r) return false;
    const factor = scaleFactor(r.servings, servings);
    for (const i of r.ingredients) shop.push({ raw: i.raw, qty: i.qty, unit: i.unit, item: i.item, recipe: title ?? r.title, factor });
    return true;
  };

  if (b.recipe_id) {
    if (!(await addRecipe(b.recipe_id, b.servings ?? null))) return c.json({ error: 'not_found' }, 404);
  } else {
    const monday = weekStart(b.week!);
    const excluded = new Set([...(b.excluded_entry_ids ?? []), ...(b.exclude ?? [])]);
    for (const e of await mealsInRange(db, monday, addDays(monday, 6))) {
      if (!e.recipe_id) continue;
      const included = !excluded.has(e.id);
      meals.push({
        entry_id: e.id, recipe_id: e.recipe_id, date: e.date, meal: e.meal, title: e.title, emoji: e.emoji, photo_url: e.photo_url,
        servings: e.servings ?? e.recipe_servings, included,
      });
      if (included) await addRecipe(e.recipe_id, e.servings ?? b.servings ?? null);
    }
  }

  const [pantry, items] = await Promise.all([loadPantry(db), liveItems(db, listId)]);
  const onList = items.map((t) => ({ name: taskItemName(t.title), title: t.title, done: !!t.completed }));
  const body: GroceryPreviewResponse = { lines: combineGroceries(shop, pantry, onList), meals, list_id: listId };
  return c.json(body);
});

groceriesRoutes.post(
  '/add',
  zValidator('json', z.object({
    lines: z.array(z.object({ title: z.string().trim().min(1).max(200), for: z.array(z.string().max(120)).max(30).default([]), keep: z.boolean().optional() })).min(1).max(300),
  })),
  async (c) => {
    const listId = await groceryListId(c);
    if (!listId) return c.json({ error: 'no_grocery_list' }, 409);
    const open = (await liveItems(c.var.db, listId)).filter((t) => !t.completed).map((t) => taskItemName(t.title));
    const seen = new Set<string>();
    let added = 0;
    let skipped = 0;
    for (const line of c.req.valid('json').lines) {
      const k = line.title.toLowerCase();
      if (seen.has(k) || (!line.keep && open.some((o) => itemsMatch(taskItemName(line.title), o)))) {
        skipped++;
        continue;
      }
      seen.add(k);
      await addItem(ctxOf(c), listId, line.title, line.for.length ? `For: ${line.for.join(', ')}` : undefined, c.var.session?.member_id ?? null);
      added++;
    }
    return c.json({ added, skipped } satisfies GroceryAddResponse);
  },
);
