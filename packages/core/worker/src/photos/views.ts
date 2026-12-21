import type { Album, Photo } from '@fd/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { albums, photos } from '../db/schema.ts';

export type PhotoRow = typeof photos.$inferSelect;

/** `key` is the stored R2 key (`display/<hash>.<ext>` or `thumb/<hash>.<ext>`), served under /api/photos/file/. */
export const fileUrl = (key: string): string => `/api/photos/file/${key}`;

export function photoView(p: PhotoRow): Photo {
  return {
    id: p.id,
    album_id: p.album_id,
    taken_at: p.taken_at,
    width: p.width,
    height: p.height,
    url: fileUrl(p.display_key),
    thumb_url: fileUrl(p.thumb_key),
    caption: p.caption,
    uploaded_by: p.uploaded_by,
  };
}

/**
 * Albums with count, cover thumbnail and updated time, newest activity first. With `onlyId`, just that album
 * (or nothing). The cover is the album's cover_photo_id when set, else its newest upload.
 */
export async function loadAlbums(db: Db, onlyId?: string): Promise<Album[]> {
  const albumRows = onlyId
    ? await db.select().from(albums).where(eq(albums.id, onlyId))
    : await db.select().from(albums);
  if (albumRows.length === 0) return [];
  const photoRows = onlyId
    ? await db.select().from(photos).where(eq(photos.album_id, onlyId))
    : await db.select().from(photos);

  const byAlbum = new Map<string, PhotoRow[]>();
  for (const p of photoRows) {
    const list = byAlbum.get(p.album_id) ?? [];
    list.push(p);
    byAlbum.set(p.album_id, list);
  }

  return albumRows
    .map((a) => {
      const list = byAlbum.get(a.id) ?? [];
      let newest: PhotoRow | null = null;
      for (const p of list) if (!newest || p.created_at > newest.created_at) newest = p;
      const pinned = a.cover_photo_id ? list.find((p) => p.id === a.cover_photo_id) : undefined;
      const cover = pinned ?? newest;
      return {
        id: a.id,
        name: a.name,
        count: list.length,
        cover_url: cover ? fileUrl(cover.thumb_key) : null,
        updated: newest ? newest.created_at : a.created_at,
      };
    })
    .sort((x, y) => y.updated - x.updated);
}

/** Photos of one album in the order they were taken (upload time when there is no taken_at). */
export async function albumPhotos(db: Db, albumId: string): Promise<PhotoRow[]> {
  const rows = await db.select().from(photos).where(eq(photos.album_id, albumId));
  return rows.sort((a, b) => (a.taken_at ?? a.created_at) - (b.taken_at ?? b.created_at) || a.id.localeCompare(b.id));
}

/** Fisher-Yates with the Workers CSPRNG (order only; not a security boundary). */
export function shuffle<T>(items: T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const r = crypto.getRandomValues(new Uint32Array(1))[0]!;
    const j = r % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
