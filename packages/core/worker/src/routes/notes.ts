import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { etag } from 'hono/etag';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { NoteColor, NoteResponse, Note, NotesResponse, OkResponse } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { notes } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';

/**
 * Household notes, shared with everyone (no per-member ownership).
 *  - GET    /api/notes           (NotesResponse; etag; unarchived, pinned first then most recently edited)
 *  - POST   /api/notes           (NoteResponse, 201)
 *  - GET    /api/notes/:id       (NoteResponse; etag)
 *  - PATCH  /api/notes/:id       (NoteResponse; any subset of the fields)
 *  - DELETE /api/notes/:id       archives the note (OkResponse); archived notes are not listed or served
 */
export const notesRoutes = new Hono<AppEnv>();

const COLORS = ['sun', 'mint', 'sky', 'rose', 'lilac'] as const;
const TITLE_MAX = 200;
const BODY_MAX = 20_000;

const noteFields = z.object({
  title: z.string().max(TITLE_MAX).optional(),
  body: z.string().max(BODY_MAX).optional(),
  color: z.enum(COLORS).nullable().optional(),
  pinned: z.boolean().optional(),
});

type Row = typeof notes.$inferSelect;

function view(r: Row): Note {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    color: (r.color as NoteColor | null) ?? null,
    pinned: r.pinned,
    created_by: r.created_by,
    updated_by: r.updated_by,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** The note when it exists and is not archived. */
async function findLive(db: Db, id: string): Promise<Row | undefined> {
  return db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), isNull(notes.archived_at)))
    .get();
}

/** GET /api/notes */
notesRoutes.get('/', etag(), async (c) => {
  const rows = await c.var.db
    .select()
    .from(notes)
    .where(isNull(notes.archived_at))
    .orderBy(desc(notes.pinned), desc(notes.updated_at));
  const body: NotesResponse = { notes: rows.map(view) };
  return c.json(body);
});

/** POST /api/notes {title?, body?, color?, pinned?} */
notesRoutes.post('/', zValidator('json', noteFields), async (c) => {
  const f = c.req.valid('json');
  const now = c.var.providers.clock.now();
  const by = c.var.session?.member_id ?? null;
  const [row] = await c.var.db
    .insert(notes)
    .values({
      id: crypto.randomUUID(),
      title: f.title ?? '',
      body: f.body ?? '',
      color: f.color ?? null,
      pinned: f.pinned ?? false,
      created_by: by,
      updated_by: by,
      created_at: now,
      updated_at: now,
    })
    .returning();
  const body: NoteResponse = { note: view(row!) };
  return c.json(body, 201);
});

/** GET /api/notes/:id */
notesRoutes.get('/:id', etag(), async (c) => {
  const row = await findLive(c.var.db, c.req.param('id'));
  if (!row) return c.json({ error: 'not_found' }, 404);
  const body: NoteResponse = { note: view(row) };
  return c.json(body);
});

/** PATCH /api/notes/:id: the fields sent are changed; the editor and the time are recorded. */
notesRoutes.patch('/:id', zValidator('json', noteFields), async (c) => {
  const db = c.var.db;
  const id = c.req.param('id');
  if (!(await findLive(db, id))) return c.json({ error: 'not_found' }, 404);
  const f = c.req.valid('json');
  const patch: Partial<typeof notes.$inferInsert> = {
    updated_at: c.var.providers.clock.now(),
    updated_by: c.var.session?.member_id ?? null,
  };
  if (f.title !== undefined) patch.title = f.title;
  if (f.body !== undefined) patch.body = f.body;
  if (f.color !== undefined) patch.color = f.color;
  if (f.pinned !== undefined) patch.pinned = f.pinned;
  const [row] = await db.update(notes).set(patch).where(eq(notes.id, id)).returning();
  const body: NoteResponse = { note: view(row!) };
  return c.json(body);
});

/** DELETE /api/notes/:id: archive (kept in D1, no longer listed). */
notesRoutes.delete('/:id', async (c) => {
  const db = c.var.db;
  const id = c.req.param('id');
  if (!(await findLive(db, id))) return c.json({ error: 'not_found' }, 404);
  const now = c.var.providers.clock.now();
  await db
    .update(notes)
    .set({ archived_at: now, updated_at: now, updated_by: c.var.session?.member_id ?? null })
    .where(eq(notes.id, id));
  const body: OkResponse = { ok: true };
  return c.json(body);
});
