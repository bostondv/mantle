import { Hono, type Context } from 'hono';
import { desc, eq } from 'drizzle-orm';
import type { Drawing, DrawingsResponse, OkResponse, UploadDrawingResponse } from '@fd/shared';
import { drawings } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { DISPLAY_MAX_BYTES, sniffImage, THUMB_MAX_BYTES } from '../photos/image.ts';
import { requireRoom } from '../entitlements/guard.ts';
import { addCounter, PHOTO_BYTES_KEY } from '../entitlements/usage.ts';

/**
 * Drawings, shared with everyone. The PNG and its thumbnail live in the private PHOTOS bucket under drawings/; the
 * images are served only to signed-in clients (the auth gate covers /api). A drawing is never edited, so its image
 * URLs are immutable.
 *  - GET    /api/drawings              (DrawingsResponse; newest first)
 *  - POST   /api/drawings              (multipart: image, thumb, width, height; UploadDrawingResponse, 201)
 *  - GET    /api/drawings/:id/image    the PNG
 *  - GET    /api/drawings/:id/thumb    the thumbnail PNG
 *  - DELETE /api/drawings/:id          removes the row and both R2 objects (OkResponse)
 */
export const drawingsRoutes = new Hono<AppEnv>();

/** Largest side of a drawing, in px (the client exports at most 2048; this is the sanity bound). */
const SIDE_MAX = 8192;

type Row = typeof drawings.$inferSelect;

function view(r: Row): Drawing {
  return {
    id: r.id,
    title: r.title,
    width: r.width,
    height: r.height,
    image_url: `/api/drawings/${r.id}/image`,
    thumb_url: `/api/drawings/${r.id}/thumb`,
    created_by: r.created_by,
    created_at: r.created_at,
  };
}

/** A whole-number side from a form field, or null. */
function side(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= SIDE_MAX ? n : null;
}

/** GET /api/drawings */
drawingsRoutes.get('/', async (c) => {
  const rows = await c.var.db.select().from(drawings).orderBy(desc(drawings.created_at));
  const body: DrawingsResponse = { drawings: rows.map(view) };
  return c.json(body);
});

/**
 * POST /api/drawings: multipart with `image` (a PNG of at most 4 MB) and `thumb` (a PNG of at most 512 KB), plus the
 * image's `width` and `height`. The type is checked from the bytes (PNG magic), never from the file name or type.
 */
drawingsRoutes.post('/', async (c) => {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return c.json({ error: 'bad_request' }, 400);
  }
  const image = form.get('image');
  const thumb = form.get('thumb');
  if (!(image instanceof File) || !(thumb instanceof File)) return c.json({ error: 'missing_files' }, 400);
  if (image.size > DISPLAY_MAX_BYTES || thumb.size > THUMB_MAX_BYTES) return c.json({ error: 'too_large' }, 413);
  const width = side(form.get('width'));
  const height = side(form.get('height'));
  if (width === null || height === null) return c.json({ error: 'bad_request' }, 400);

  const imageBytes = new Uint8Array(await image.arrayBuffer());
  const thumbBytes = new Uint8Array(await thumb.arrayBuffer());
  if (sniffImage(imageBytes) !== 'png' || sniffImage(thumbBytes) !== 'png') return c.json({ error: 'unsupported_type' }, 400);

  const id = crypto.randomUUID();
  const imageKey = `drawings/${id}.png`;
  const thumbKey = `drawings/${id}-thumb.png`;
  const bytes = imageBytes.byteLength + thumbBytes.byteLength;
  // the plan's byte cap, before and after the write (see routes/photos.ts): a refusal leaves nothing in the bucket
  await requireRoom(c, 'photo_bytes', bytes);
  await Promise.all([
    c.env.PHOTOS.put(imageKey, imageBytes, { httpMetadata: { contentType: 'image/png' } }),
    c.env.PHOTOS.put(thumbKey, thumbBytes, { httpMetadata: { contentType: 'image/png' } }),
  ]);
  try {
    await requireRoom(c, 'photo_bytes', bytes);
  } catch (err) {
    await c.env.PHOTOS.delete([imageKey, thumbKey]);
    throw err;
  }
  const [row] = await c.var.db
    .insert(drawings)
    .values({
      id,
      title: null,
      image_key: imageKey,
      thumb_key: thumbKey,
      bytes,
      width,
      height,
      created_by: c.var.session?.member_id ?? null,
      created_at: c.var.providers.clock.now(),
      updated_at: c.var.providers.clock.now(),
    })
    .returning();
  await addCounter(c.var.db, PHOTO_BYTES_KEY, bytes);
  const body: UploadDrawingResponse = { drawing: view(row!) };
  return c.json(body, 201);
});

/** Serves one stored PNG: private, immutable, nosniff; a conditional request gets 304 from R2. */
async function serve(c: Context<AppEnv>, kind: 'image' | 'thumb') {
  const row = await c.var.db
    .select()
    .from(drawings)
    .where(eq(drawings.id, c.req.param('id') ?? ''))
    .get();
  if (!row) return c.json({ error: 'not_found' }, 404);
  const obj = await c.env.PHOTOS.get(kind === 'image' ? row.image_key : row.thumb_key, { onlyIf: c.req.raw.headers });
  if (!obj) return c.json({ error: 'not_found' }, 404);
  c.header('ETag', obj.httpEtag);
  c.header('Cache-Control', 'private, max-age=31536000, immutable');
  c.header('X-Content-Type-Options', 'nosniff');
  // R2 returns an object without a body when a conditional header matched (If-None-Match): 304.
  if (!('body' in obj)) return c.body(null, 304);
  c.header('Content-Type', 'image/png');
  c.header('Content-Length', String(obj.size));
  return c.body(obj.body, 200);
}

/** GET /api/drawings/:id/image */
drawingsRoutes.get('/:id/image', (c) => serve(c, 'image'));

/** GET /api/drawings/:id/thumb */
drawingsRoutes.get('/:id/thumb', (c) => serve(c, 'thumb'));

/** DELETE /api/drawings/:id */
drawingsRoutes.delete('/:id', async (c) => {
  const db = c.var.db;
  const id = c.req.param('id');
  const row = await db.select().from(drawings).where(eq(drawings.id, id)).get();
  if (!row) return c.json({ error: 'not_found' }, 404);
  await db.delete(drawings).where(eq(drawings.id, id));
  await c.env.PHOTOS.delete([row.image_key, row.thumb_key]);
  if (row.bytes > 0) await addCounter(db, PHOTO_BYTES_KEY, -row.bytes);
  const body: OkResponse = { ok: true };
  return c.json(body);
});
