import { zValidator } from '@hono/zod-validator';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Draft, DraftsResponse, Recipe } from '@fd/shared';
import { drafts } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { draftDataSchema, guessEmoji, normaliseDraft } from '../meals/draft.ts';
import { checkPhotoKey } from '../meals/photo.ts';
import { draftData, getDraftRow, insertDraft, readyDrafts, rowToDraft } from '../meals/draftstore.ts';
import { creatorOf, createRecipe, draftToRecipe, getRecipe } from '../meals/store.ts';

/**
 * Drafts (plan section 5): review, and the hand-off to another device. Stored on the server.
 *  - GET /api/drafts  (DraftsResponse: drafts waiting for review, newest first)
 *  - POST /api/drafts { draft? }  a manual draft (blank when omitted)
 *  - GET /api/drafts/:id ; PATCH /api/drafts/:id { draft } ; DELETE /api/drafts/:id (discard)
 *  - POST /api/drafts/:id/save  creates the recipe (201 Recipe); 409 when already saved
 *  - GET /api/drafts/:id/photo  the copied photo while it is still a draft
 */
export const draftsRoutes = new Hono<AppEnv>();

const idParam = z.object({ id: z.string().min(1).max(60) });
const blank = { title: 'New recipe', servings: null, prep_minutes: null, cook_minutes: null, tags: [], ingredients: [], steps: [] };

draftsRoutes.get('/', async (c) => {
  const body: DraftsResponse = { drafts: (await readyDrafts(c.var.db)).map(rowToDraft) };
  return c.json(body);
});

draftsRoutes.post('/', zValidator('json', z.object({ draft: draftDataSchema.optional() })), async (c) => {
  const data = normaliseDraft(c.req.valid('json').draft ?? draftDataSchema.parse(blank));
  const draft: Draft = await insertDraft(c.var.db, c.var.providers.clock.now(), {
    source_type: 'manual', input_ref: null, data, created_by: creatorOf(c.var.session),
  });
  return c.json(draft, 201);
});

draftsRoutes.get('/:id', zValidator('param', idParam), async (c) => {
  const row = await getDraftRow(c.var.db, c.req.valid('param').id);
  return row ? c.json(rowToDraft(row)) : c.json({ error: 'not_found' }, 404);
});

draftsRoutes.get('/:id/photo', zValidator('param', idParam), async (c) => {
  const row = await getDraftRow(c.var.db, c.req.valid('param').id);
  const key = row ? draftData(row)?.photo_key : null;
  const obj = key ? await c.env.PHOTOS.get(key) : null;
  if (!obj) return c.json({ error: 'not_found' }, 404);
  c.header('Cache-Control', 'private, max-age=31536000, immutable');
  c.header('X-Content-Type-Options', 'nosniff');
  return c.body(obj.body, 200, { 'Content-Type': obj.httpMetadata?.contentType ?? 'application/octet-stream' });
});

draftsRoutes.patch('/:id', zValidator('param', idParam), zValidator('json', z.object({ draft: draftDataSchema })), async (c) => {
  const row = await getDraftRow(c.var.db, c.req.valid('param').id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (row.status === 'saved') return c.json({ error: 'already_saved' }, 409);
  const incoming = c.req.valid('json').draft;
  // a guessed emoji follows the title until someone picks one themselves
  const before = draftData(row);
  if (before && incoming.emoji === guessEmoji(before.title) && incoming.title !== before.title) incoming.emoji = null;
  const next = normaliseDraft(incoming);
  // a photo can be kept, removed, or swapped for an uploaded one (POST /api/recipes/photo)
  const current = draftData(row)?.photo_key ?? null;
  const bad = await checkPhotoKey(c.var.db, c.env.PHOTOS, next.photo_key ?? null, { kind: 'draft', id: row.id, currentKey: current });
  if (bad) return c.json({ error: bad }, 400);
  const updated_at = c.var.providers.clock.now();
  await c.var.db.update(drafts).set({ draft_json: next, status: 'ready', updated_at }).where(eq(drafts.id, row.id));
  if (current && next.photo_key !== current) await c.env.PHOTOS.delete(current);
  return c.json(rowToDraft({ ...row, draft_json: next, status: 'ready', updated_at }));
});

draftsRoutes.post('/:id/save', zValidator('param', idParam), async (c) => {
  const db = c.var.db;
  const row = await getDraftRow(db, c.req.valid('param').id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  const data = draftData(row);
  if (row.status === 'saved') return c.json({ error: 'already_saved', recipe_id: data?.saved_recipe_id ?? null }, 409);
  if (!data) return c.json({ error: 'not_ready' }, 409);
  const now = c.var.providers.clock.now();
  const id = await createRecipe(db, now, draftToRecipe(data), row.created_by ?? creatorOf(c.var.session));
  await db.update(drafts).set({ status: 'saved', draft_json: { ...data, saved_recipe_id: id }, updated_at: now }).where(eq(drafts.id, row.id));
  if (row.input_ref?.startsWith('drafts/')) await c.env.PHOTOS.delete(row.input_ref);
  return c.json((await getRecipe(db, now, id)) as Recipe, 201);
});

draftsRoutes.delete('/:id', zValidator('param', idParam), async (c) => {
  const row = await getDraftRow(c.var.db, c.req.valid('param').id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  await c.var.db.delete(drafts).where(eq(drafts.id, row.id));
  if (row.input_ref?.startsWith('drafts/')) await c.env.PHOTOS.delete(row.input_ref);
  const photo = draftData(row)?.photo_key;
  if (photo && row.status !== 'saved') await c.env.PHOTOS.delete(photo);
  return c.json({ ok: true });
});
