import { and, eq } from 'drizzle-orm';
import type { BindListRequest, HouseholdConfig, ListSyncInfo } from '@fd/shared';
import { schema } from '../db/index.ts';
import { memberById } from '../household.ts';
import { tasksOf, type SyncCtx } from './ctx.ts';
import { syncBinding, unlinkSyncId } from './sync.ts';
import { newId, type ListRow, type SyncRow } from './store.ts';

const { choreMirrors, listSyncs } = schema;

/** The sync info the API shows for one binding. */
export function toSyncInfo(s: SyncRow, h: HouseholdConfig): ListSyncInfo {
  return {
    list_id: s.list_id,
    member_id: s.member_id,
    member_name: memberById(h, s.member_id)?.name ?? s.member_id,
    google_list_id: s.google_list_id,
    status: s.status,
    error: s.error,
    last_pulled_at: s.last_pulled_at,
  };
}

/**
 * Whether a Google list is already the target of one of this member's bindings (a list, or "My chores"), or the household's
 * chores list (for the primary). One Google list is synced by one app list only: two would import each other's tasks.
 * `self` names the binding being changed, which does not count against itself.
 */
export async function googleListInUse(ctx: SyncCtx, member: string, googleId: string, self: { sync?: string; mirror?: boolean } = {}): Promise<boolean> {
  const { db, household } = ctx;
  if (member === household.primaryMember && household.choresList === googleId) return true;
  const syncs = await db.select().from(listSyncs).where(and(eq(listSyncs.member_id, member), eq(listSyncs.google_list_id, googleId))).all();
  if (syncs.some((s) => s.id !== self.sync)) return true;
  const mirror = await db.select().from(choreMirrors).where(and(eq(choreMirrors.member_id, member), eq(choreMirrors.google_list_id, googleId))).get();
  return !!mirror && !self.mirror;
}

export type BindOutcome = { sync: SyncRow } | 'not_found' | 'in_use';

/**
 * Binds one adult's Google Tasks list to an app list (PUT /api/lists/:id/syncs/me). An existing binding of the same list is
 * replaced (its links go; the Google list is not touched). The new binding's first pass runs now, so the response carries
 * the state after it. A Google failure before anything is bound (not connected, Google down) throws.
 */
export async function bindList(ctx: SyncCtx, list: ListRow, member: string, target: BindListRequest): Promise<BindOutcome> {
  const { db, clock } = ctx;
  const tasks = tasksOf(ctx, member);
  const existing = await db.select().from(listSyncs).where(and(eq(listSyncs.list_id, list.id), eq(listSyncs.member_id, member))).get();

  let googleId: string;
  if ('create' in target) {
    googleId = (await tasks.createList(list.title)).id;
  } else {
    googleId = target.google_list_id;
    if (!(await tasks.lists()).some((l) => l.id === googleId)) return 'not_found';
    if (await googleListInUse(ctx, member, googleId, { sync: existing?.id })) return 'in_use';
  }

  if (existing && existing.google_list_id === googleId) {
    // the same Google list again: keep the links and run a pass (which also clears an error that is now fixed)
    const again = { ...existing, status: 'active' as const, error: null };
    await db.update(listSyncs).set({ status: 'active', error: null }).where(eq(listSyncs.id, existing.id));
    await syncBinding(ctx, again);
  } else {
    if (existing) await unlinkSyncId(db, existing.id);
    const sync: SyncRow = {
      id: newId('sy'), list_id: list.id, member_id: member, google_list_id: googleId, status: 'active', error: null,
      last_pulled_at: null, created_at: clock.now(),
    };
    await db.insert(listSyncs).values(sync);
    await syncBinding(ctx, sync);
  }
  const sync = await db.select().from(listSyncs).where(and(eq(listSyncs.list_id, list.id), eq(listSyncs.member_id, member))).get();
  return { sync: sync! };
}
