import { zValidator } from '@hono/zod-validator';
import { and, asc, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import type { BatchItem } from 'drizzle-orm/batch';
import { z } from 'zod';
import type { DeleteMealResponse, MealsResponse, MealType, MoveMealResponse } from '@fd/shared';
import { mealEntries, recipes as recipesT } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';
import { addDays, isDay } from '../lib/time.ts';
import { syncMealSlots, type MealSyncContext } from '../meals/calendar-sync.ts';
import { PLAN_SLOTS } from '../meals/settings.ts';
import { actorOf, mealEntryById, mealsInRange, newId } from '../meals/store.ts';

/**
 * Meal plan (plan section 5).
 *  - GET /api/meals?from=YYYY-MM-DD&to=YYYY-MM-DD  (MealsResponse; at most 62 days; `to` defaults to from + 6)
 *  - `meal` is breakfast, lunch, dinner or other (tied to no meal, never on the calendar)
 *  - PUT /api/meals/:date/:meal  set a dish: { recipe_id | free_text, servings?, note?, position?, append?, added_by? }  (MealEntry)
 *  - DELETE /api/meals/:date/:meal[?position=N]  clear one dish, or the whole slot
 *  - POST /api/meals/move  { from: {date, meal, position}, to: {date, meal, position?}, mode: 'move' | 'swap' }  drag and drop, atomic (D1 batch)
 *  - PATCH /api/meals/:id  { servings?, note? }
 *  - POST /api/meals/:id/cooked  { cooked?: boolean } cook mode's last step; false un-marks it
 * A set, clear or PATCH re-syncs that slot's event on the family calendar when planned meals are on (meals/calendar-sync.ts).
 */
export const mealsRoutes = new Hono<AppEnv>();

const calendarSync = (c: Context<AppEnv>): MealSyncContext => ({
  db: c.var.db,
  providers: c.var.providers,
  household: c.var.household,
  origin: c.env.PUBLIC_ORIGIN,
});

const day = z.string().refine((s) => isDay(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'bad_date');
const meal = z.enum(PLAN_SLOTS);
const servings = z.number().int().min(1).max(100).nullable();
const memberId = z.string().min(1).max(40);
/** blank is no note */
const note = z.string().trim().max(500).nullable().transform((s) => s || null);
const MAX_RANGE_DAYS = 62;

mealsRoutes.get('/', zValidator('query', z.object({ from: day, to: day.optional() })), async (c) => {
  const { from } = c.req.valid('query');
  const to = c.req.valid('query').to ?? addDays(from, 6);
  if (to < from || addDays(from, MAX_RANGE_DAYS) < to) return c.json({ error: 'bad_range' }, 400);
  const body: MealsResponse = { from, to, entries: await mealsInRange(c.var.db, from, to) };
  return c.json(body);
});

const setBody = z
  .object({
    recipe_id: z.string().min(1).max(60).nullish(),
    free_text: z.string().trim().min(1).max(200).nullish(),
    servings: servings.optional(),
    note: note.optional(),
    position: z.number().int().min(0).max(20).optional(),
    append: z.boolean().optional(),
    added_by: memberId.nullish(),
  })
  .refine((b) => !!b.recipe_id !== !!b.free_text, { message: 'exactly one of recipe_id or free_text' });

mealsRoutes.put('/:date/:meal', zValidator('param', z.object({ date: day, meal })), zValidator('json', setBody), async (c) => {
  const db = c.var.db;
  const { date, meal: slot } = c.req.valid('param');
  const b = c.req.valid('json');
  if (b.added_by && !memberById(c.var.household, b.added_by)) return c.json({ error: 'invalid_request', message: 'unknown member' }, 400);
  if (b.recipe_id && !(await db.select({ id: recipesT.id }).from(recipesT).where(eq(recipesT.id, b.recipe_id)).get())) {
    return c.json({ error: 'recipe_not_found' }, 404);
  }
  const existing = await db.select().from(mealEntries).where(and(eq(mealEntries.date, date), eq(mealEntries.meal, slot))).all();
  const position = b.append ? (existing.length ? Math.max(...existing.map((e) => e.position)) + 1 : 0) : b.position ?? 0;
  const hit = existing.find((e) => e.position === position);
  const values = { recipe_id: b.recipe_id ?? null, free_text: b.recipe_id ? null : b.free_text!, servings: b.servings ?? null };
  if (hit) {
    // same dish again keeps its cooked mark; a different dish starts fresh
    const same = hit.recipe_id === values.recipe_id && hit.free_text === values.free_text;
    await db.update(mealEntries).set({ ...values, note: b.note !== undefined ? b.note : same ? hit.note : null, cooked_at: same ? hit.cooked_at : null, added_by: actorOf(c.var.session, b.added_by) }).where(eq(mealEntries.id, hit.id));
    await syncMealSlots(calendarSync(c), [{ date, meal: slot }]);
    return c.json(await mealEntryById(db, hit.id));
  }
  const id = newId('me');
  await db.insert(mealEntries).values({ id, date, meal: slot, position, ...values, note: b.note ?? null, cooked_at: null, added_by: actorOf(c.var.session, b.added_by) });
  await syncMealSlots(calendarSync(c), [{ date, meal: slot }]);
  return c.json(await mealEntryById(db, id), 201);
});

mealsRoutes.delete(
  '/:date/:meal',
  zValidator('param', z.object({ date: day, meal })),
  zValidator('query', z.object({ position: z.coerce.number().int().min(0).max(20).optional() })),
  async (c) => {
    const { date, meal: slot } = c.req.valid('param');
    const { position } = c.req.valid('query');
    const cond = and(eq(mealEntries.date, date), eq(mealEntries.meal, slot), position === undefined ? undefined : eq(mealEntries.position, position));
    const gone = await c.var.db.delete(mealEntries).where(cond).returning({ id: mealEntries.id });
    await syncMealSlots(calendarSync(c), [{ date, meal: slot }]);
    const body: DeleteMealResponse = { deleted: gone.length };
    return c.json(body);
  },
);

const spot = z.object({ date: day, meal });
const moveBody = z.object({
  from: spot.extend({ position: z.number().int().min(0).max(20), id: z.string().min(1).max(60).optional() }),
  to: spot.extend({ position: z.number().int().min(0).max(20).optional() }),
  mode: z.enum(['move', 'swap']),
});

// Registered before '/:id' routes; POST /move does not collide with POST /:id/cooked.
mealsRoutes.post('/move', zValidator('json', moveBody), async (c) => {
  const db = c.var.db;
  const { from, to, mode } = c.req.valid('json');
  const inSlot = (s: { date: string; meal: MealType }) =>
    db.select().from(mealEntries).where(and(eq(mealEntries.date, s.date), eq(mealEntries.meal, s.meal))).orderBy(asc(mealEntries.position)).all();
  const sameSlot = from.date === to.date && from.meal === to.meal;
  const src = await inSlot(from);
  // With `from.id`, the dish is matched by id: a retried request whose first attempt already moved it is a noop
  // instead of moving whichever dish now sits at that position.
  const dragged = from.id ? src.find((e) => e.id === from.id) : src.find((e) => e.position === from.position);
  if (!dragged) {
    const moved = from.id ? await mealEntryById(db, from.id) : null;
    if (moved) return c.json({ mode: 'noop', entry: moved, other: null } satisfies MoveMealResponse);
    return c.json({ error: 'not_found' }, 404);
  }
  const dst = sameSlot ? src : await inSlot(to);
  const target = dst.find((e) => e.position === (to.position ?? 0));
  const set = (id: string, v: Partial<typeof mealEntries.$inferInsert>) => db.update(mealEntries).set(v).where(eq(mealEntries.id, id));

  let done: MoveMealResponse['mode'] = mode;
  let other: string | null = null;
  const writes: BatchItem<'sqlite'>[] = [];
  if (target?.id === dragged.id || (mode === 'move' && sameSlot)) {
    done = 'noop';
  } else if (mode === 'swap' && target) {
    other = target.id;
    writes.push(set(dragged.id, { date: to.date, meal: to.meal, position: target.position }), set(target.id, { date: from.date, meal: from.meal, position: dragged.position }));
  } else {
    // move (or a swap into an empty slot): close the gap behind, open one in the target, keep both slots dense
    done = 'move';
    if (sameSlot) return c.json({ error: 'invalid_request', message: 'same slot' }, 400);
    src.filter((e) => e.id !== dragged.id).forEach((e, i) => e.position !== i && writes.push(set(e.id, { position: i })));
    const at = Math.min(to.position ?? dst.length, dst.length);
    dst.forEach((e, i) => {
      const p = i < at ? i : i + 1;
      if (e.position !== p) writes.push(set(e.id, { position: p }));
    });
    writes.push(set(dragged.id, { date: to.date, meal: to.meal, position: at }));
  }
  if (writes.length) await db.batch(writes as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]);
  if (done !== 'noop') await syncMealSlots(calendarSync(c), sameSlot ? [from] : [from, { date: to.date, meal: to.meal }]);
  const body: MoveMealResponse = { mode: done, entry: (await mealEntryById(db, dragged.id))!, other: other ? await mealEntryById(db, other) : null };
  return c.json(body);
});

const idParam = z.object({ id: z.string().min(1).max(60) });

const patchBody = z
  .object({ servings: servings.optional(), note: note.optional() })
  .refine((b) => b.servings !== undefined || b.note !== undefined, { message: 'servings or note' });

mealsRoutes.patch('/:id', zValidator('param', idParam), zValidator('json', patchBody), async (c) => {
  const { id } = c.req.valid('param');
  const patch = c.req.valid('json');
  const r = await c.var.db.update(mealEntries).set(patch).where(eq(mealEntries.id, id)).returning({ date: mealEntries.date, meal: mealEntries.meal });
  if (!r.length) return c.json({ error: 'not_found' }, 404);
  // the calendar event shows no notes
  if (patch.servings !== undefined) await syncMealSlots(calendarSync(c), r);
  return c.json(await mealEntryById(c.var.db, id));
});

mealsRoutes.post('/:id/cooked', zValidator('param', idParam), zValidator('json', z.object({ cooked: z.boolean().default(true) }).default({ cooked: true })), async (c) => {
  const { id } = c.req.valid('param');
  const cooked_at = c.req.valid('json').cooked ? c.var.providers.clock.now() : null;
  const r = await c.var.db.update(mealEntries).set({ cooked_at }).where(eq(mealEntries.id, id)).returning({ id: mealEntries.id });
  return r.length ? c.json(await mealEntryById(c.var.db, id)) : c.json({ error: 'not_found' }, 404);
});
