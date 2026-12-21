import { eq, or } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { photos } from '../db/schema.ts';
import type { PhotoRow } from './views.ts';

/**
 * After photo rows are deleted: remove the R2 objects of `rows` that no remaining row still uses. Keys are derived
 * from the content hash, so this is normally every object, but it stays safe if a key is ever shared.
 */
export async function deleteUnusedObjects(db: Db, bucket: R2Bucket, rows: Pick<PhotoRow, 'display_key' | 'thumb_key'>[]): Promise<void> {
  const keys = new Set(rows.flatMap((r) => [r.display_key, r.thumb_key]));
  for (const key of keys) {
    const used = await db
      .select({ id: photos.id })
      .from(photos)
      .where(or(eq(photos.display_key, key), eq(photos.thumb_key, key)))
      .limit(1);
    if (used.length === 0) await bucket.delete(key);
  }
}
