import { eq, ne } from 'drizzle-orm';
import { drafts, recipes } from '../db/schema.ts';
import type { Db } from '../db/index.ts';
import type { FetchedImage } from '../providers/fetch-page.ts';

/** Recipe photo storage in R2 (keys `recipes/<id>.<ext>`). */

export interface Sniffed {
  mime: string;
  ext: string;
}

/** Image type from the first bytes (never trusts the server's content-type). */
export function sniffImage(b: Uint8Array): Sniffed | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { mime: 'image/png', ext: 'png' };
  const tag = (o: number, s: string) => [...s].every((ch, i) => b[o + i] === ch.charCodeAt(0));
  if (tag(0, 'RIFF') && tag(8, 'WEBP')) return { mime: 'image/webp', ext: 'webp' };
  if (tag(0, 'GIF8')) return { mime: 'image/gif', ext: 'gif' };
  return null;
}

/**
 * Downloads a recipe photo with `fetchImage` and stores it. Returns the R2 key, or null when there is no photo
 * (a missing or odd image never fails an import).
 */
export async function copyImageToR2(
  bucket: R2Bucket,
  url: string | null | undefined,
  fetchImage: ((u: string) => Promise<FetchedImage | null>) | null,
  name: string,
): Promise<string | null> {
  if (!url || !fetchImage) return null;
  let img: FetchedImage | null;
  try {
    img = await fetchImage(url);
  } catch {
    return null;
  }
  if (!img) return null;
  const type = sniffImage(img.bytes);
  if (!type) return null;
  const key = `recipes/${name}.${type.ext}`;
  await bucket.put(key, img.bytes, { httpMetadata: { contentType: type.mime } });
  return key;
}

export const photoUrl = (recipeId: string, key: string | null, version: number): string | null =>
  key ? `/api/recipes/${recipeId}/photo?v=${version}` : null;

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export interface PhotoOwner {
  kind: 'recipe' | 'draft';
  /** null when the recipe does not exist yet */
  id: string | null;
  currentKey: string | null;
}

/**
 * Whether `key` may be attached to this recipe or draft. Null (remove) and the current key are always fine; any other
 * key must be an uploaded object in R2 that no other recipe or unsaved draft already uses.
 */
export async function checkPhotoKey(
  db: Db,
  photos: R2Bucket,
  key: string | null,
  owner: PhotoOwner,
): Promise<'photo_not_found' | 'photo_in_use' | null> {
  if (key === null || key === owner.currentKey) return null;
  if (!key.startsWith('recipes/') || !(await photos.head(key))) return 'photo_not_found';
  const recipeRows = await db.select({ id: recipes.id }).from(recipes).where(eq(recipes.photo_key, key)).all();
  if (recipeRows.some((r) => !(owner.kind === 'recipe' && r.id === owner.id))) return 'photo_in_use';
  const draftRows = await db.select({ id: drafts.id, data: drafts.draft_json }).from(drafts).where(ne(drafts.status, 'saved')).all();
  for (const d of draftRows) {
    if (owner.kind === 'draft' && d.id === owner.id) continue;
    if ((d.data as { photo_key?: string | null } | null)?.photo_key === key) return 'photo_in_use';
  }
  return null;
}

/** An upload nothing refers to is deleted once it is this old: long enough for a pick that is still on its way to a save. */
const ORPHAN_PHOTO_AGE_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Nightly: deletes the recipe photos that no recipe or draft refers to any more, such as an upload that was never saved
 * or a photo a draft let go of. Only objects older than ORPHAN_PHOTO_AGE_MS count. Returns how many were deleted.
 */
export async function sweepOrphanPhotos(db: Db, photos: R2Bucket, now = Date.now()): Promise<number> {
  const referenced = new Set<string>();
  for (const r of await db.select({ key: recipes.photo_key }).from(recipes).all()) {
    if (r.key) referenced.add(r.key);
  }
  for (const d of await db.select({ data: drafts.draft_json }).from(drafts).all()) {
    const key = (d.data as { photo_key?: string | null } | null)?.photo_key;
    if (key) referenced.add(key);
  }
  const stale: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await photos.list({ prefix: 'recipes/', cursor, limit: 1000 });
    for (const o of page.objects) {
      if (now - o.uploaded.getTime() > ORPHAN_PHOTO_AGE_MS && !referenced.has(o.key)) stale.push(o.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (let i = 0; i < stale.length; i += 1000) await photos.delete(stale.slice(i, i + 1000));
  return stale.length;
}
