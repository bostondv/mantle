import { and, eq, inArray } from 'drizzle-orm';
import { logTransient, tasksOf, type SyncCtx } from './ctx.ts';
import { memberById } from '../household.ts';
import { pushItems } from './sync.ts';
import { liveItems, linkKey, newId, firstPosition, isShoppingList, liveList, type ItemRow } from './store.ts';
import { placeAisle } from './aisles.ts';
import type { AisleId } from '@fd/shared';
import { schema } from '../db/index.ts';
import type { Db } from '../db/index.ts';

/**
 * Subtasks (docs/design/subtasks.md). One level: a subtask has a parent, a parent has none. The rules live here, in one place:
 *  - the parent is a live item of the same list and is itself top level (depth <= 1);
 *  - a task that has subtasks cannot become a subtask;
 *  - moving a task to another list moves its subtasks with it;
 *  - removing a parent removes its subtasks.
 * `position` orders an item among its siblings (the other subtasks of its parent, or the other top-level items).
 */
export type ParentProblem = 'parent_not_found' | 'parent_is_subtask' | 'has_subtasks' | 'self_parent';

/** Why `parentId` cannot be the parent of `item` (null for a new item) among the live items of its list; null when it can. */
export function parentProblem(all: ItemRow[], item: Pick<ItemRow, 'id'> | null, parentId: string): ParentProblem | null {
  if (item && item.id === parentId) return 'self_parent';
  const parent = all.find((i) => i.id === parentId);
  if (!parent) return 'parent_not_found';
  if (parent.parent_id) return 'parent_is_subtask';
  if (item && all.some((i) => i.parent_id === item.id)) return 'has_subtasks';
  return null;
}

export const PARENT_MESSAGES: Record<ParentProblem | 'bad_target', string> = {
  parent_not_found: 'parent_id must be another item of this list',
  parent_is_subtask: 'parent_id is itself a subtask: subtasks go one level deep',
  has_subtasks: 'this item has subtasks, so it cannot become a subtask',
  self_parent: 'an item cannot be its own parent',
  bad_target: 'after must be another item at the target level, in the same section of this list',
};

/** The live subtasks of an item, by position. */
export async function subtasksOf(db: Db, listId: string, parentId: string): Promise<ItemRow[]> {
  return (await liveItems(db, listId)).filter((i) => i.parent_id === parentId).sort(byPosition);
}

const byPosition = (a: ItemRow, b: ItemRow) => a.position - b.position || a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Removes an item (a tombstone, so a sync does not bring it back) and, for a parent, its subtasks in the same batch, then
 * pushes every one of them. Returns the ids removed.
 */
export async function removeItem(ctx: SyncCtx, listId: string, item: ItemRow): Promise<string[]> {
  const now = ctx.clock.now();
  const subs = item.parent_id ? [] : await subtasksOf(ctx.db, listId, item.id);
  const ids = [...subs.map((s) => s.id), item.id];
  await ctx.db.update(schema.listItems).set({ deleted_at: now, updated_at: now }).where(inArray(schema.listItems.id, ids));
  await pushItems(ctx, listId, ids);
  return ids;
}

/** The aisle to store for an item of this list: placed (dictionary, saved corrections, then AI) on a shopping list, null on a to-do list. */
export async function aisleForList(ctx: SyncCtx, listId: string, title: string): Promise<AisleId | null> {
  const list = await liveList(ctx.db, listId);
  return list && isShoppingList(list, ctx.household.groceryList) ? placeAisle(ctx.env, ctx.db, title) : null;
}

/** One item added to the top of a list, then pushed to the list's bindings. `by` is the member who added it (null: a frame). */
export async function addItem(
  ctx: SyncCtx, listId: string, title: string, notes: string | undefined, by: string | null, extra: { due?: string | null; starred?: boolean; parent_id?: string } = {},
): Promise<ItemRow> {
  const now = ctx.clock.now();
  const aisle = await aisleForList(ctx, listId, title);
  // a subtask goes to the end of its parent's subtasks; anything else lands first
  const siblings = extra.parent_id ? await subtasksOf(ctx.db, listId, extra.parent_id) : [];
  const position = extra.parent_id ? (siblings.length ? Math.max(...siblings.map((i) => i.position)) + 1 : 0) : await firstPosition(ctx.db, listId);
  const row: ItemRow = {
    id: newId('li'), list_id: listId, title, notes: notes ?? null, starred: extra.starred ?? false, due: extra.due ?? null, aisle, completed: false, position,
    parent_id: extra.parent_id ?? null, created_by: by, created_at: now, updated_at: now, deleted_at: null,
  };
  await ctx.db.insert(schema.listItems).values(row);
  await pushItems(ctx, listId, [row.id]);
  return row;
}

/**
 * Moves an item to another list: the old item becomes a tombstone (the push machinery removes its task from every old
 * binding, with the usual retry through the pending pass, and a later pull never revives a tombstone) and a new item with
 * the same content lands first in the target list (and is created in the target's bindings). A parent takes its subtasks
 * along (new items too, under the new parent); a subtask arrives as a top-level item. Returns the new item.
 */
export async function moveToList(ctx: SyncCtx, item: ItemRow, targetId: string, aisle?: AisleId): Promise<ItemRow> {
  const now = ctx.clock.now();
  // a shopping target files the item under its name's aisle (or the one just chosen); a to-do list has none
  const placed = aisle ?? (await aisleForList(ctx, targetId, item.title));
  const subs = item.parent_id ? [] : await subtasksOf(ctx.db, item.list_id, item.id);
  const row: ItemRow = {
    ...item, aisle: placed, id: newId('li'), list_id: targetId, parent_id: null, position: await firstPosition(ctx.db, targetId), updated_at: now, deleted_at: null,
  };
  const subRows: ItemRow[] = [];
  for (const s of subs) {
    subRows.push({ ...s, aisle: await aisleForList(ctx, targetId, s.title), id: newId('li'), list_id: targetId, parent_id: row.id, updated_at: now, deleted_at: null });
  }
  const writes = [
    ctx.db.update(schema.listItems).set({ deleted_at: now, updated_at: now }).where(inArray(schema.listItems.id, [item.id, ...subs.map((s) => s.id)])),
    ctx.db.insert(schema.listItems).values(row),
    ...(subRows.length ? [ctx.db.insert(schema.listItems).values(subRows)] : []),
  ];
  await ctx.db.batch(writes as [(typeof writes)[number], ...(typeof writes)[number][]]);
  await pushItems(ctx, item.list_id, [...subs.map((s) => s.id), item.id]);
  await pushItems(ctx, targetId, [row.id, ...subRows.map((s) => s.id)]);
  return row;
}

/** Why the item cannot go under `parentId` (a parent that is gone, a subtask, ...); null when it can or `parentId` is null/undefined. */
export async function placementProblem(db: Db, listId: string, itemId: string, parentId: string | null | undefined): Promise<ParentProblem | null> {
  if (!parentId) return null;
  const all = await liveItems(db, listId);
  return parentProblem(all, all.find((i) => i.id === itemId) ?? null, parentId);
}

/**
 * Puts a live item at a place: under `parentId` (undefined = unchanged, null = top level) right after `after`, one of the
 * siblings of that level within the item's section (open or ticked: the lists show them apart; null = first). The item
 * takes a position between its new neighbours; when they have no room (equal or too close) the level is renumbered.
 *  - `after` undefined: the end of the level, or, for an outdent, right after the old parent (and so after its subtasks).
 *  - `after` is lenient about what a drop naturally names: the new parent itself means first subtask; a subtask while
 *    going to top level means after that subtask's family.
 * Returns the sibling that now precedes it (null = first) and its parent, so the sync can mirror the move, or 'bad_target'
 * (callers ask placementProblem about the parent first, for its reason).
 */
export async function moveItem(
  ctx: SyncCtx, listId: string, itemId: string, after: string | null | undefined, parentId?: string | null,
): Promise<{ previous: string | null; parent: string | null; reparented: boolean } | 'bad_target'> {
  const all = await liveItems(ctx.db, listId);
  const item = all.find((i) => i.id === itemId)!;
  const oldParent = item.parent_id ?? null;
  const parent = parentId === undefined ? oldParent : parentId;
  if (parent && parentProblem(all, item, parent)) return 'bad_target'; // callers check placementProblem first for a reason
  let afterId = after;
  if (afterId) {
    const a = all.find((i) => i.id === afterId);
    if (!a) return 'bad_target';
    if (a.id === parent) afterId = null;
    else if (!parent && a.parent_id) afterId = a.parent_id;
    else if ((a.parent_id ?? null) !== parent) return 'bad_target';
    if (afterId === item.id) return 'bad_target';
  }
  const level = all.filter((i) => (i.parent_id ?? null) === parent && i.id !== itemId).sort(byPosition);
  let section: ItemRow[];
  let at: number;
  if (afterId !== undefined && after !== undefined) {
    section = level.filter((i) => i.completed === item.completed);
    const i = afterId === null ? -1 : section.findIndex((s) => s.id === afterId);
    if (afterId !== null && i < 0) return 'bad_target';
    at = i + 1;
  } else {
    section = level;
    // an outdent without a place goes right after the old parent; anything else to the end
    const outdent = parent === null && oldParent !== null ? level.findIndex((s) => s.id === oldParent) : -1;
    at = outdent >= 0 ? outdent + 1 : level.length;
  }
  const prev = section[at - 1];
  const next = section[at];
  let position: number;
  if (prev && next) position = (prev.position + next.position) / 2;
  else if (prev) position = prev.position + 1;
  else if (next) position = next.position - 1;
  else position = item.position;
  const crowded = (prev && position <= prev.position + 1e-6) || (next && position >= next.position - 1e-6);
  if (crowded) {
    const order = [...section];
    order.splice(at, 0, item);
    // renumber from the section's smallest position so the open and ticked sections never swap places
    const base = Math.min(...order.map((i) => i.position));
    for (let i = 0; i < order.length; i++) {
      if (order[i]!.id === itemId) position = base + i;
      else await ctx.db.update(schema.listItems).set({ position: base + i }).where(eq(schema.listItems.id, order[i]!.id));
    }
  }
  const reparented = parent !== oldParent;
  await ctx.db.update(schema.listItems).set({ position, parent_id: parent, ...(reparented ? { updated_at: ctx.clock.now() } : {}) }).where(eq(schema.listItems.id, itemId));
  return { previous: prev?.id ?? null, parent, reparented };
}

/** Mirrors a move to every active binding: the task goes under the task of its parent (if any), after the task of the sibling that now precedes it. Best effort. */
export async function pushMove(ctx: SyncCtx, listId: string, itemId: string, previous: string | null, parent: string | null = null, except?: string): Promise<void> {
  const syncs = await ctx.db.select().from(schema.listSyncs).where(and(eq(schema.listSyncs.list_id, listId), eq(schema.listSyncs.status, 'active')));
  for (const sync of syncs) {
    if (sync.id === except || !memberById(ctx.household, sync.member_id)) continue;
    try {
      const link = await ctx.db.select().from(schema.itemLinks).where(linkKey({ item_id: itemId, sync_id: sync.id })).get();
      if (!link) continue; // not in Google yet: the pending push creates it at the end
      const prevLink = previous ? await ctx.db.select().from(schema.itemLinks).where(linkKey({ item_id: previous, sync_id: sync.id })).get() : undefined;
      if (previous && !prevLink) continue;
      const parentLink = parent ? await ctx.db.select().from(schema.itemLinks).where(linkKey({ item_id: parent, sync_id: sync.id })).get() : undefined;
      if (parent && !parentLink) continue;
      const t = await tasksOf(ctx, sync.member_id).moveTask(sync.google_list_id, link.task_id, prevLink?.task_id ?? null, parentLink?.task_id ?? null);
      if (t) await ctx.db.update(schema.itemLinks).set({ google_updated: t.updated_at, synced_at: ctx.clock.now() }).where(linkKey(link));
    } catch (err) {
      logTransient('lists move', err);
    }
  }
}

/** Mirrors where an item now sits (its parent, and the sibling before it) to the bindings, except `except`. For changes that did not come through a move (a pull). */
export async function mirrorPlacement(ctx: SyncCtx, itemId: string, except?: string): Promise<void> {
  const item = await ctx.db.select().from(schema.listItems).where(eq(schema.listItems.id, itemId)).get();
  if (!item || item.deleted_at) return;
  const level = (await liveItems(ctx.db, item.list_id)).filter((i) => (i.parent_id ?? null) === (item.parent_id ?? null)).sort(byPosition);
  const at = level.findIndex((i) => i.id === itemId);
  await pushMove(ctx, item.list_id, itemId, level[at - 1]?.id ?? null, item.parent_id ?? null, except);
}
