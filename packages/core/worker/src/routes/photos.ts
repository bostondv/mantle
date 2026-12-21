import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type {
  AlbumOnlyResponse,
  AlbumResponse,
  AlbumsResponse,
  OkResponse,
  OnThisDayResponse,
  ScreensaverResponse,
  UploadPhotoResponse,
} from '@fd/shared';
import { albums, photos } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { deleteUnusedObjects } from '../photos/objects.ts';
import { contentHash, contentTypeForKeyName, contentTypeOf, DISPLAY_MAX_BYTES, KEY_NAME, sniffImage, THUMB_MAX_BYTES } from '../photos/image.ts';
import { albumPhotos, loadAlbums, photoView, shuffle } from '../photos/views.ts';
import { requireRoom } from '../entitlements/guard.ts';
import { addCounter, PHOTO_BYTES_KEY } from '../entitlements/usage.ts';
import { addDays, dayOf } from '../lib/time.ts';

/**
 * Photos and screensaver (plan section 6). R2 stays private; images only to signed-in clients (the auth gate covers
 * every path under /api/photos). Keys are content hashes: display/<hash>.<ext> and thumb/<hash>.<ext>.
 */
export const photosRoutes = new Hono<AppEnv>();

/** The screensaver takes the newest photos up to this many. */
const SCREENSAVER_MAX = 500;
/** On-this-day lists at most this many earlier-year matches. */
const ON_THIS_DAY_MAX = 20;

const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => addDays(d, 0) === d, 'not a date');
const albumName = z.string().trim().min(1).max(60);

// ---- albums ---------------------------------------------------------------------------------------------------------

/** GET /api/photos/albums */
photosRoutes.get('/albums', async (c) => {
  const body: AlbumsResponse = { albums: await loadAlbums(c.var.db) };
  return c.json(body);
});

/** POST /api/photos/albums {name} */
photosRoutes.post('/albums', zValidator('json', z.object({ name: albumName })), async (c) => {
  const { name } = c.req.valid('json');
  const now = c.var.providers.clock.now();
  const id = crypto.randomUUID();
  await c.var.db.insert(albums).values({ id, name, created_at: now, created_by: c.var.session?.member_id ?? null });
  const album = (await loadAlbums(c.var.db, id))[0];
  const body: AlbumOnlyResponse = { album: album! };
  return c.json(body, 201);
});

/** GET /api/photos/albums/:id: the album and its photos (with thumb and display URLs). */
photosRoutes.get('/albums/:id', async (c) => {
  const id = c.req.param('id');
  const album = (await loadAlbums(c.var.db, id))[0];
  if (!album) return c.json({ error: 'not_found' }, 404);
  const rows = await albumPhotos(c.var.db, id);
  const body: AlbumResponse = { album, photos: rows.map(photoView) };
  return c.json(body);
});

/** PATCH /api/photos/albums/:id {name?, cover_photo_id?} */
photosRoutes.patch(
  '/albums/:id',
  zValidator(
    'json',
    z.object({
      name: albumName.optional(),
      cover_photo_id: z.string().min(1).max(64).nullable().optional(),
    }),
  ),
  async (c) => {
    const db = c.var.db;
    const id = c.req.param('id');
    const body = c.req.valid('json');
    const existing = await db.select({ id: albums.id }).from(albums).where(eq(albums.id, id)).get();
    if (!existing) return c.json({ error: 'not_found' }, 404);
    if (body.cover_photo_id) {
      const cover = await db
        .select({ id: photos.id })
        .from(photos)
        .where(and(eq(photos.id, body.cover_photo_id), eq(photos.album_id, id)))
        .get();
      if (!cover) return c.json({ error: 'bad_cover' }, 400);
    }
    const patch: { name?: string; cover_photo_id?: string | null } = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.cover_photo_id !== undefined) patch.cover_photo_id = body.cover_photo_id;
    if (Object.keys(patch).length > 0) await db.update(albums).set(patch).where(eq(albums.id, id));
    const album = (await loadAlbums(db, id))[0];
    const out: AlbumOnlyResponse = { album: album! };
    return c.json(out);
  },
);

/** DELETE /api/photos/albums/:id: removes the album and its photos (each photo belongs to one album). */
photosRoutes.delete('/albums/:id', async (c) => {
  const db = c.var.db;
  const id = c.req.param('id');
  const existing = await db.select({ id: albums.id }).from(albums).where(eq(albums.id, id)).get();
  if (!existing) return c.json({ error: 'not_found' }, 404);
  const rows = await albumPhotos(db, id);
  if (rows.length > 0) await db.delete(photos).where(eq(photos.album_id, id));
  await deleteUnusedObjects(db, c.env.PHOTOS, rows);
  const freed = rows.reduce((sum, r) => sum + r.bytes, 0);
  if (freed > 0) await addCounter(db, PHOTO_BYTES_KEY, -freed);
  await db.delete(albums).where(eq(albums.id, id));
  const body: OkResponse = { ok: true };
  return c.json(body);
});

// ---- upload ---------------------------------------------------------------------------------------------------------

const UploadFields = z.object({
  taken_at: z.string().regex(/^\d{1,13}$/).transform(Number).optional(),
  width: z.string().regex(/^\d{1,5}$/).transform(Number).optional(),
  height: z.string().regex(/^\d{1,5}$/).transform(Number).optional(),
  caption: z.string().trim().min(1).max(200).optional(),
});

/**
 * POST /api/photos/albums/:id/upload: multipart with `display` (<= 4 MB) and `thumb` (<= 512 KB), each WebP, JPEG or
 * PNG by magic bytes, plus optional taken_at (epoch ms), width, height and caption. A display copy whose content hash
 * is already stored is skipped: nothing is written and `{skipped: true, id}` comes back.
 */
photosRoutes.post('/albums/:id/upload', async (c) => {
  const db = c.var.db;
  const albumId = c.req.param('id');
  const album = await db.select({ id: albums.id }).from(albums).where(eq(albums.id, albumId)).get();
  if (!album) return c.json({ error: 'not_found' }, 404);

  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return c.json({ error: 'bad_request' }, 400);
  }
  const display = form.get('display');
  const thumb = form.get('thumb');
  if (!(display instanceof File) || !(thumb instanceof File)) return c.json({ error: 'missing_files' }, 400);
  if (display.size > DISPLAY_MAX_BYTES || thumb.size > THUMB_MAX_BYTES) return c.json({ error: 'too_large' }, 413);

  const text = (name: string) => {
    const v = form.get(name);
    return typeof v === 'string' && v !== '' ? v : undefined;
  };
  const fields = UploadFields.safeParse({
    taken_at: text('taken_at'),
    width: text('width'),
    height: text('height'),
    caption: text('caption'),
  });
  if (!fields.success) return c.json({ error: 'bad_request' }, 400);

  const displayBytes = new Uint8Array(await display.arrayBuffer());
  const thumbBytes = new Uint8Array(await thumb.arrayBuffer());
  const displayExt = sniffImage(displayBytes);
  const thumbExt = sniffImage(thumbBytes);
  if (!displayExt || !thumbExt) return c.json({ error: 'unsupported_type' }, 400);

  const id = await contentHash(displayBytes);
  const existing = await db.select({ id: photos.id }).from(photos).where(eq(photos.id, id)).get();
  if (existing) {
    const body: UploadPhotoResponse = { skipped: true, id };
    return c.json(body);
  }

  const displayKey = `display/${id}.${displayExt}`;
  const thumbKey = `thumb/${id}.${thumbExt}`;
  const bucket = c.env.PHOTOS;
  const bytes = displayBytes.byteLength + thumbBytes.byteLength;
  // The plan's caps (album photos, and bytes across photos, recipe photos and drawings) are checked before the bucket is
  // written, so a refusal writes nothing. They are checked again after the write, right before the row: another upload may
  // have taken the room meanwhile. A refusal then gives the objects back unless a row still uses them.
  await requireRoom(c, 'photos');
  await requireRoom(c, 'photo_bytes', bytes);
  await Promise.all([
    bucket.put(displayKey, displayBytes, { httpMetadata: { contentType: contentTypeOf(displayExt) } }),
    bucket.put(thumbKey, thumbBytes, { httpMetadata: { contentType: contentTypeOf(thumbExt) } }),
  ]);
  try {
    // a concurrent upload of this very photo may have written its row meanwhile: that one is kept, as below
    if (await db.select({ id: photos.id }).from(photos).where(eq(photos.id, id)).get()) {
      const body: UploadPhotoResponse = { skipped: true, id };
      return c.json(body);
    }
    await requireRoom(c, 'photos');
    await requireRoom(c, 'photo_bytes', bytes);
  } catch (err) {
    await deleteUnusedObjects(db, bucket, [{ display_key: displayKey, thumb_key: thumbKey }]);
    throw err;
  }

  const { taken_at, width, height, caption } = fields.data;
  const [row] = await db
    .insert(photos)
    .values({
      id,
      album_id: albumId,
      taken_at: taken_at ?? null,
      width: width ?? null,
      height: height ?? null,
      display_key: displayKey,
      thumb_key: thumbKey,
      bytes,
      uploaded_by: c.var.session?.member_id ?? null,
      created_at: c.var.providers.clock.now(),
      caption: caption ?? null,
    })
    .onConflictDoNothing()
    .returning();
  // A concurrent upload of the same photo won the race: its row is the one kept.
  if (!row) {
    const body: UploadPhotoResponse = { skipped: true, id };
    return c.json(body);
  }
  await addCounter(db, PHOTO_BYTES_KEY, bytes);
  const body: UploadPhotoResponse = { skipped: false, photo: photoView(row) };
  return c.json(body, 201);
});

// ---- screensaver and on this day -----------------------------------------------------------------------------------

/** GET /api/photos/screensaver: the newest photos (up to SCREENSAVER_MAX), shuffled. */
photosRoutes.get('/screensaver', async (c) => {
  const rows = await c.var.db.select().from(photos).orderBy(desc(photos.created_at)).limit(SCREENSAVER_MAX);
  const body: ScreensaverResponse = { photos: shuffle(rows).map(photoView) };
  return c.json(body);
});

/**
 * GET /api/photos/on-this-day?date=YYYY-MM-DD (default: today in the household zone). Photos taken on the same month
 * and day in earlier years, newest year first. With none, the single most recent photo and fallback: true.
 */
photosRoutes.get(
  '/on-this-day',
  zValidator('query', z.object({ date: dayString.optional() })),
  async (c) => {
    const tz = c.var.providers.clock.timezone;
    const date = c.req.valid('query').date ?? dayOf(c.var.providers.clock.now(), tz);
    const md = date.slice(5);
    const year = Number(date.slice(0, 4));
    const rows = await c.var.db.select().from(photos);

    const matches = rows
      .filter((p) => p.taken_at !== null && dayOf(p.taken_at, tz).slice(5) === md && Number(dayOf(p.taken_at, tz).slice(0, 4)) < year)
      .sort((a, b) => b.taken_at! - a.taken_at!)
      .slice(0, ON_THIS_DAY_MAX);

    let picked = matches;
    let fallback = false;
    if (picked.length === 0 && rows.length > 0) {
      const newest = rows.reduce((best, p) => ((p.taken_at ?? p.created_at) > (best.taken_at ?? best.created_at) ? p : best));
      picked = [newest];
      fallback = true;
    }
    const body: OnThisDayResponse = { date, photos: picked.map(photoView), fallback };
    return c.json(body);
  },
);

// ---- files ----------------------------------------------------------------------------------------------------------

/**
 * GET /api/photos/file/:kind/:key: the stored bytes. The content type comes from the key's extension, and
 * `nosniff` stops browsers guessing. ETag and If-None-Match are honoured by R2.
 */
photosRoutes.get('/file/:kind/:key', async (c) => {
  const kind = c.req.param('kind');
  const key = c.req.param('key');
  const contentType = contentTypeForKeyName(key);
  if ((kind !== 'display' && kind !== 'thumb') || !KEY_NAME.test(key) || !contentType) {
    return c.json({ error: 'not_found' }, 404);
  }
  const obj = await c.env.PHOTOS.get(`${kind}/${key}`, { onlyIf: c.req.raw.headers });
  if (!obj) return c.json({ error: 'not_found' }, 404);

  c.header('ETag', obj.httpEtag);
  c.header('Cache-Control', 'private, max-age=31536000, immutable');
  c.header('X-Content-Type-Options', 'nosniff');
  // R2 returns an object without a body when a conditional header matched (If-None-Match): 304.
  if (!('body' in obj)) return c.body(null, 304);
  c.header('Content-Type', contentType);
  c.header('Content-Length', String(obj.size));
  return c.body(obj.body, 200);
});

// ---- delete one photo -------------------------------------------------------------------------------------------------

/** DELETE /api/photos/:id: removes the row, its cover pointer and the R2 objects no other row uses. */
photosRoutes.delete('/:id', async (c) => {
  const db = c.var.db;
  const id = c.req.param('id');
  const row = await db.select().from(photos).where(eq(photos.id, id)).get();
  if (!row) return c.json({ error: 'not_found' }, 404);
  await db.delete(photos).where(eq(photos.id, id));
  await db
    .update(albums)
    .set({ cover_photo_id: null })
    .where(and(eq(albums.id, row.album_id), eq(albums.cover_photo_id, id)));
  await deleteUnusedObjects(db, c.env.PHOTOS, [row]);
  if (row.bytes > 0) await addCounter(db, PHOTO_BYTES_KEY, -row.bytes);
  const body: OkResponse = { ok: true };
  return c.json(body);
});
