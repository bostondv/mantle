import { and, desc, eq, lt, ne } from 'drizzle-orm';
import type { Draft, DraftData, DraftSourceType } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { drafts } from '../db/schema.ts';
import { draftCounts } from './draft.ts';
import { newId } from './store.ts';

/** Draft rows. `draft_json` is a DraftData, plus `saved_recipe_id` once saved. */
type Stored = DraftData & { saved_recipe_id?: string };
type Row = typeof drafts.$inferSelect;

export function rowToDraft(r: Row): Draft {
  const data = r.draft_json as Stored | null;
  return {
    id: r.id, source_type: r.source_type, status: r.status, input_ref: r.input_ref,
    draft: data ? (({ saved_recipe_id: _s, ...d }) => d)(data) : null,
    created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at,
    counts: draftCounts(data), recipe_id: data?.saved_recipe_id ?? null,
    photo_url: data?.photo_key ? `/api/drafts/${r.id}/photo?v=${r.updated_at}` : null,
  };
}

export async function insertDraft(
  db: Db,
  now: number,
  o: { id?: string; source_type: DraftSourceType; input_ref: string | null; data: DraftData; created_by: string | null },
): Promise<Draft> {
  const row: Row = {
    id: o.id ?? newId('drf'), source_type: o.source_type, status: 'ready', input_ref: o.input_ref, draft_json: o.data,
    created_by: o.created_by, created_at: now, updated_at: now,
  };
  await db.insert(drafts).values(row);
  return rowToDraft(row);
}

export const getDraftRow = (db: Db, id: string) => db.select().from(drafts).where(eq(drafts.id, id)).get();
export const readyDrafts = (db: Db) => db.select().from(drafts).where(eq(drafts.status, 'ready')).orderBy(desc(drafts.created_at)).limit(20).all();
export const draftData = (r: Row) => r.draft_json as Stored | null;

const DAY = 86_400_000;
/** The title a new blank draft gets (POST /api/drafts without a draft). */
const BLANK_TITLE = 'New recipe';

const isBlank = (d: DraftData | null): boolean =>
  d !== null && [BLANK_TITLE, ''].includes(d.title.trim()) && d.ingredients.length === 0 && d.steps.length === 0;

/**
 * Nightly cleanup of drafts that were never saved: any unsaved draft over 7 days old, and blank drafts (no title,
 * ingredients or steps) over 1 day old. Their copied and uploaded photos go too. Saved recipes are never touched.
 * Returns how many drafts were deleted.
 */
export async function purgeStaleDrafts(db: Db, bucket: R2Bucket, now = Date.now()): Promise<number> {
  const older = await db.select().from(drafts).where(and(ne(drafts.status, 'saved'), lt(drafts.created_at, now - DAY))).all();
  const dead = older.filter((r) => r.created_at < now - 7 * DAY || isBlank(draftData(r)));
  for (const r of dead) {
    await db.delete(drafts).where(eq(drafts.id, r.id));
    if (r.input_ref?.startsWith('drafts/')) await bucket.delete(r.input_ref);
    const photo = draftData(r)?.photo_key;
    if (photo) await bucket.delete(photo);
  }
  return dead.length;
}
