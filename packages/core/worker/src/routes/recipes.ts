import { zValidator } from '@hono/zod-validator';
import { and, eq, ne } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Recipe, RecipesResponse } from '@fd/shared';
import { mealEntries, recipes as recipesT } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { dayOf, isDay } from '../lib/time.ts';
import { releaseRoom, reserveRoom } from '../entitlements/guard.ts';
import { checkPhotoKey, MAX_PHOTO_BYTES, sniffImage } from '../meals/photo.ts';
import { patchRecipeSchema, recipeInputSchema } from '../meals/draft.ts';
import { PLAN_SLOTS } from '../meals/settings.ts';
import {
  actorOf, creatorOf, createRecipe, deleteRecipe, getRecipe, listRecipes, mealEntryById, newId, updateRecipe,
} from '../meals/store.ts';

/**
 * Recipes (plan section 5).
 *  - GET /api/recipes?q=&tags=a,b&favourite=1&quick=1&sort=recent|not-had-lately|alpha&limit=  (RecipesResponse)
 *  - GET /api/recipes/:id[?servings=N]  (Recipe; N scales the quantities)
 *  - GET /api/recipes/:id/photo  (the R2 photo; recipe.photo_url points here)
 *  - POST /api/recipes/photo (multipart, field `photo`) -> 201 { photo_key }; 400 not_an_image, 413 photo_too_large
 *  - POST /api/recipes ; PATCH /api/recipes/:id ; DELETE /api/recipes/:id
 *  - POST /api/recipes/:id/cooked  (cook mode started from the library)
 */
export const recipesRoutes = new Hono<AppEnv>();

const flag = z.enum(['1', 'true', '0', 'false']).optional().transform((v) => v === '1' || v === 'true');
const listQuery = z.object({
  q: z.string().max(100).optional(),
  tags: z.string().max(300).optional(),
  favourite: flag,
  quick: flag,
  sort: z.enum(['recent', 'not-had-lately', 'alpha']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
const idParam = z.object({ id: z.string().min(1).max(60) });

recipesRoutes.get('/', zValidator('query', listQuery), async (c) => {
  const q = c.req.valid('query');
  const r = await listRecipes(c.var.db, c.var.providers.clock.now(), {
    q: q.q, tags: q.tags?.split(',').map((t) => t.trim()).filter(Boolean), favourite: q.favourite, quick: q.quick, sort: q.sort, limit: q.limit,
  });
  const body: RecipesResponse = { recipes: r.items, tags: r.tags, total: r.total };
  return c.json(body);
});

recipesRoutes.get('/:id', zValidator('param', idParam), zValidator('query', z.object({ servings: z.coerce.number().int().min(1).max(1000).optional() })), async (c) => {
  const recipe = await getRecipe(c.var.db, c.var.providers.clock.now(), c.req.valid('param').id, c.req.valid('query').servings);
  return recipe ? c.json(recipe) : c.json({ error: 'not_found' }, 404);
});

recipesRoutes.get('/:id/photo', zValidator('param', idParam), async (c) => {
  const r = await c.var.db.select({ key: recipesT.photo_key }).from(recipesT).where(eq(recipesT.id, c.req.valid('param').id)).get();
  const obj = r?.key ? await c.env.PHOTOS.get(r.key) : null;
  if (!obj) return c.json({ error: 'not_found' }, 404);
  c.header('Cache-Control', 'private, max-age=31536000, immutable'); // the URL carries ?v=<updated_at>
  c.header('X-Content-Type-Options', 'nosniff');
  return c.body(obj.body, 200, { 'Content-Type': obj.httpMetadata?.contentType ?? 'application/octet-stream' });
});

recipesRoutes.post('/photo', async (c) => {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('photo');
  if (!(file instanceof File)) return c.json({ error: 'not_an_image' }, 400);
  if (file.size > MAX_PHOTO_BYTES) return c.json({ error: 'photo_too_large' }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) return c.json({ error: 'not_an_image' }, 400);
  const photo_key = `recipes/${crypto.randomUUID()}.${type.ext}`;
  // a recipe photo counts in the plan's byte total from its upload (it is attached to a recipe later); a failed write gives it back
  await reserveRoom(c, 'photo_bytes', bytes.byteLength);
  try {
    await c.env.PHOTOS.put(photo_key, bytes, { httpMetadata: { contentType: type.mime } });
  } catch (err) {
    await releaseRoom(c, 'photo_bytes', bytes.byteLength);
    throw err;
  }
  return c.json({ photo_key }, 201);
});

recipesRoutes.post('/', zValidator('json', recipeInputSchema), async (c) => {
  const now = c.var.providers.clock.now();
  const photoKey = c.req.valid('json').photo_key;
  if (photoKey) {
    const bad = await checkPhotoKey(c.var.db, c.env.PHOTOS, photoKey, { kind: 'recipe', id: null, currentKey: null });
    if (bad) return c.json({ error: bad }, 400);
  }
  const id = await createRecipe(c.var.db, now, c.req.valid('json'), creatorOf(c.var.session));
  return c.json((await getRecipe(c.var.db, now, id)) as Recipe, 201);
});

recipesRoutes.patch('/:id', zValidator('param', idParam), zValidator('json', patchRecipeSchema), async (c) => {
  const now = c.var.providers.clock.now();
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');
  const before = await c.var.db.select({ key: recipesT.photo_key }).from(recipesT).where(eq(recipesT.id, id)).get();
  if (!before) return c.json({ error: 'not_found' }, 404);
  if (body.photo_key !== undefined) {
    const bad = await checkPhotoKey(c.var.db, c.env.PHOTOS, body.photo_key, { kind: 'recipe', id, currentKey: before.key });
    if (bad) return c.json({ error: bad }, 400);
  }
  if (!(await updateRecipe(c.var.db, now, id, body))) return c.json({ error: 'not_found' }, 404);
  if (before.key && body.photo_key !== undefined && body.photo_key !== before.key) await c.env.PHOTOS.delete(before.key);
  return c.json((await getRecipe(c.var.db, now, id)) as Recipe);
});

recipesRoutes.delete('/:id', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param');
  const r = await deleteRecipe(c.var.db, id);
  if (!r.deleted) return c.json({ error: 'not_found' }, 404);
  // the photo goes too unless another recipe still points at it
  if (r.photo_key) {
    const other = await c.var.db.select({ id: recipesT.id }).from(recipesT).where(and(eq(recipesT.photo_key, r.photo_key), ne(recipesT.id, id))).get();
    if (!other) await c.env.PHOTOS.delete(r.photo_key);
  }
  return c.json({ ok: true });
});

/**
 * Cook mode started from the recipe (not from a planned meal): marks today's entry for this recipe cooked, or adds
 * one to today's dinner. Returns the MealEntry.
 */
recipesRoutes.post(
  '/:id/cooked',
  zValidator('param', idParam),
  zValidator('json', z.object({ date: z.string().refine(isDay).optional(), meal: z.enum(PLAN_SLOTS).optional() }).default({})),
  async (c) => {
    const db = c.var.db;
    const now = c.var.providers.clock.now();
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    if (!(await db.select({ id: recipesT.id }).from(recipesT).where(eq(recipesT.id, id)).get())) return c.json({ error: 'not_found' }, 404);
    const date = body.date ?? dayOf(now, c.var.household.timezone);
    const same = await db.select().from(mealEntries).where(and(eq(mealEntries.recipe_id, id), eq(mealEntries.date, date))).all();
    const hit = same.find((m) => !body.meal || m.meal === body.meal);
    if (hit) {
      await db.update(mealEntries).set({ cooked_at: now }).where(eq(mealEntries.id, hit.id));
      return c.json(await mealEntryById(db, hit.id));
    }
    const meal = body.meal ?? 'dinner';
    const slot = await db.select({ p: mealEntries.position }).from(mealEntries).where(and(eq(mealEntries.date, date), eq(mealEntries.meal, meal))).all();
    const entryId = newId('me');
    await db.insert(mealEntries).values({
      id: entryId, date, meal, position: slot.length ? Math.max(...slot.map((s) => s.p)) + 1 : 0, recipe_id: id, free_text: null,
      servings: null, cooked_at: now, added_by: actorOf(c.var.session),
    });
    return c.json(await mealEntryById(db, entryId), 201);
  },
);
