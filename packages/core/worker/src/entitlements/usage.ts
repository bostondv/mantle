// What the household uses, read from its own tables. Counts are read where they are kept (members, frames, album photos).
// Two totals are running counters in usage_counters, updated in the same synchronous section as the write they count:
// photo_bytes, and ai:<YYYY-MM> (AI imports per calendar month, household time zone). The nightly job recounts photo_bytes
// from the bucket's own listing, so drift from a delete the counter did not see is corrected once a day (household/jobs.ts).
import { and, count, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Usage } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { members, photos, sessions, usageCounters } from '../db/schema.ts';
import { dayOf } from '../lib/time.ts';

export const PHOTO_BYTES_KEY = 'photo_bytes';

/** 'YYYY-MM' of an instant in the household's zone: the month an AI import counts in. */
export const monthOf = (now: number, tz: string): string => dayOf(now, tz).slice(0, 7);

/** The counter an AI import counts in, for the month of `now`. */
export const aiCounterKey = (now: number, tz: string): string => `ai:${monthOf(now, tz)}`;

export async function countMembers(db: Db): Promise<number> {
  const row = await db.select({ n: count() }).from(members).where(isNull(members.archived_at)).get();
  return row?.n ?? 0;
}

/** Frames that can still sign in: a frame session whose time has not run out. */
export async function countFrames(db: Db, now: number): Promise<number> {
  const row = await db
    .select({ n: count() })
    .from(sessions)
    .where(and(eq(sessions.kind, 'frame'), gt(sessions.expires_at, now)))
    .get();
  return row?.n ?? 0;
}

export async function countPhotos(db: Db): Promise<number> {
  const row = await db.select({ n: count() }).from(photos).get();
  return row?.n ?? 0;
}

export async function counterValue(db: Db, key: string): Promise<number> {
  const row = await db.select({ value: usageCounters.value }).from(usageCounters).where(eq(usageCounters.key, key)).get();
  return row?.value ?? 0;
}

/** Adds `delta` (negative to give back) to a counter, creating it at 0 first. Returns nothing: read it again when it matters. */
export async function addCounter(db: Db, key: string, delta: number): Promise<void> {
  await db
    .insert(usageCounters)
    .values({ key, value: delta })
    .onConflictDoUpdate({ target: usageCounters.key, set: { value: sql`${usageCounters.value} + ${delta}` } });
}

export async function setCounter(db: Db, key: string, value: number): Promise<void> {
  await db
    .insert(usageCounters)
    .values({ key, value })
    .onConflictDoUpdate({ target: usageCounters.key, set: { value } });
}

/**
 * The prefixes photo_bytes counts: album photos, drawings and recipe photos. Drafts (import inputs) and shared files are
 * temporary and not counted.
 */
export const PHOTO_PREFIXES = ['display/', 'thumb/', 'drawings/', 'recipes/'] as const;

/**
 * Recounts photo_bytes from the bucket's own listing and stores the total. The nightly job runs it. It corrects what the
 * running counter missed: a recipe photo copied in by an import (never metered at upload), a delete the counter did not see.
 * An upload that lands while the listing runs is corrected by the next night.
 */
export async function recountPhotoBytes(db: Db, bucket: R2Bucket): Promise<number> {
  let total = 0;
  for (const prefix of PHOTO_PREFIXES) {
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix, cursor, limit: 1000 });
      for (const object of page.objects) total += object.size;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  await setCounter(db, PHOTO_BYTES_KEY, total);
  return total;
}

/** The household's usage now. The counters and counts are read in one pass; a read is never refused, whatever the plan. */
export async function usageOf(db: Db, now: number, tz: string): Promise<Usage> {
  return {
    members: await countMembers(db),
    frames: await countFrames(db, now),
    photos: await countPhotos(db),
    photo_bytes: await counterValue(db, PHOTO_BYTES_KEY),
    ai_imports_this_month: await counterValue(db, aiCounterKey(now, tz)),
  };
}
