import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { HouseholdConfig } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { Env } from '../env.ts';
import { memberById } from '../household.ts';
import type { Providers } from '../providers/index.ts';
import type { TaskChange, TasksProvider } from '../providers/types.ts';
import { DISCONNECTED, failureMessage, failureOf, ListGone, logTransient, tasksOf, type SyncCtx } from './ctx.ts';
import { migrateLists } from './migrate.ts';
import { lookupAisle } from './aisles.ts';
import { mirrorPlacement } from './items.ts';
import { allItems, isShoppingList, linkKey, linksOf, liveList, newId, nextPosition, type ItemRow, type LinkRow, type SyncRow } from './store.ts';

/**
 * The two-way sync of app lists with each adult's Google Tasks (docs/design/per-user-sync.md). D1 is the source of truth;
 * every binding (list_syncs) holds one task per item (item_links).
 *
 *  - pushItems: the immediate, best-effort write of changed items to every active binding of their list (called by the
 *    list routes and by the pulls below). A failure leaves the link pending (synced_at null) for the pass.
 *  - syncLists: the cron pass. Per binding: pull what changed in Google, then push what is pending here.
 *
 * Merge rules: a deleted or cleared task (or an item tombstone) is a delete. Otherwise per field, the newer change wins,
 * comparing Google's `updated` with the item's updated_at; ties go to the app. A task we last wrote or read with the same
 * `updated` is our own echo and is skipped. A tombstone is never revived by a Google edit. An unlinked open task in a bound
 * Google list becomes an item; on a binding's first pass its title may match an existing item instead, which is linked.
 */

const { lists, listItems, listSyncs, itemLinks } = schema;

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A binding stops until someone acts (reconnect, or a new list). Transient failures never reach here. */
async function stopBinding(ctx: SyncCtx, sync: SyncRow, err: unknown): Promise<void> {
  const message = failureMessage(failureOf(err));
  if (message) await ctx.db.update(listSyncs).set({ status: 'error', error: message }).where(eq(listSyncs.id, sync.id));
}

/**
 * Writes one item to one binding: a create, an update, or the removal of a tombstone's task. Returns 'gone' when Google no
 * longer has the task to update. Throws on failure, leaving the link as it was.
 */
async function writeOne(ctx: SyncCtx, sync: SyncRow, tasks: TasksProvider, item: ItemRow, link: LinkRow | undefined): Promise<'ok' | 'gone'> {
  const now = ctx.clock.now();
  if (item.deleted_at) {
    if (link) {
      await tasks.remove(sync.google_list_id, link.task_id);
      await ctx.db.delete(itemLinks).where(linkKey(link));
    }
    return 'ok';
  }
  if (!link) {
    const place = await placeInGoogle(ctx, sync, item);
    if (place === 'wait') return 'ok'; // its parent has no task yet: the pending pass creates this one after it
    const t = await tasks.createTask(sync.google_list_id, { title: item.title, notes: item.notes ?? undefined, due: item.due, completed: item.completed, ...place });
    await ctx.db.insert(itemLinks).values({ item_id: item.id, sync_id: sync.id, task_id: t.id, google_updated: t.updated_at, synced_at: now });
    return 'ok';
  }
  const t = await tasks.updateTask(sync.google_list_id, link.task_id, { title: item.title, notes: item.notes ?? null, due: item.due ?? null, completed: item.completed });
  if (!t) return 'gone';
  await ctx.db.update(itemLinks).set({ google_updated: t.updated_at, synced_at: now }).where(linkKey(link));
  return 'ok';
}

/** A parent is written before its subtasks (Google needs the parent's task first); a removed subtask goes before its removed parent. */
const writeRank = (i: ItemRow): number => (i.parent_id ? (i.deleted_at ? 0 : 2) : 1);

/**
 * Where a new task goes in Google: a top-level item right after the task of the nearest earlier top-level item of its section
 * (open or ticked) that has one here, or first when there is none; a subtask under its parent's task and right after the task
 * of the sibling before it (Google wants `parent` and `previous` together). 'wait' when the parent is live but has no task in
 * this binding yet. A parent that is gone or deleted makes the item top level there.
 */
async function placeInGoogle(ctx: SyncCtx, sync: SyncRow, item: ItemRow): Promise<{ parent: string; previous: string | null } | { previous: string } | Record<string, never> | 'wait'> {
  if (!item.parent_id) {
    const earlier = (await ctx.db.select().from(listItems).where(and(eq(listItems.list_id, item.list_id), isNull(listItems.parent_id), isNull(listItems.deleted_at))).all())
      .filter((i) => i.id !== item.id && i.completed === item.completed && (i.position < item.position || (i.position === item.position && i.id < item.id)))
      .sort((a, b) => b.position - a.position);
    for (const sib of earlier) {
      const l = await ctx.db.select().from(itemLinks).where(linkKey({ item_id: sib.id, sync_id: sync.id })).get();
      if (l) return { previous: l.task_id };
    }
    return {};
  }
  const parent = await ctx.db.select().from(listItems).where(eq(listItems.id, item.parent_id)).get();
  if (!parent || parent.deleted_at) return {};
  const parentLink = await ctx.db.select().from(itemLinks).where(linkKey({ item_id: parent.id, sync_id: sync.id })).get();
  if (!parentLink) return 'wait';
  const before = (await ctx.db.select().from(listItems).where(and(eq(listItems.parent_id, parent.id), isNull(listItems.deleted_at))).all())
    .filter((i) => i.id !== item.id && (i.position < item.position || (i.position === item.position && i.id < item.id)))
    .sort((a, b) => b.position - a.position);
  for (const sib of before) {
    const l = await ctx.db.select().from(itemLinks).where(linkKey({ item_id: sib.id, sync_id: sync.id })).get();
    if (l) return { parent: parentLink.task_id, previous: l.task_id };
  }
  return { parent: parentLink.task_id, previous: null };
}

/** The task is gone from Google: the item is a tombstone here and the delete goes to the other bindings. */
async function googleDeleted(ctx: SyncCtx, sync: SyncRow, link: LinkRow, item: ItemRow): Promise<void> {
  await ctx.db.delete(itemLinks).where(linkKey(link));
  if (!item.deleted_at) {
    const now = ctx.clock.now();
    await ctx.db.update(listItems).set({ deleted_at: now, updated_at: now }).where(eq(listItems.id, item.id));
  }
  await pushItems(ctx, sync.list_id, [item.id], sync.id);
}

/**
 * The immediate push: each item to every active binding of its list, except `except` (the binding a change came from).
 * Best effort and never throws. A binding whose member is gone, or whose Google stopped answering for it, is left alone.
 */
export async function pushItems(ctx: SyncCtx, listId: string, itemIds: string[], except?: string): Promise<void> {
  if (!itemIds.length) return;
  const syncs = await ctx.db.select().from(listSyncs).where(and(eq(listSyncs.list_id, listId), eq(listSyncs.status, 'active')));
  for (const sync of syncs) {
    if (sync.id === except || !memberById(ctx.household, sync.member_id)) continue;
    try {
      await pushToSync(ctx, sync, itemIds);
    } catch (err) {
      logTransient('lists push', err);
    }
  }
}

async function pushToSync(ctx: SyncCtx, sync: SyncRow, itemIds: string[]): Promise<void> {
  const tasks = tasksOf(ctx, sync.member_id);
  const rows = (await Promise.all(itemIds.map((id) => ctx.db.select().from(listItems).where(eq(listItems.id, id)).get()))).filter((r): r is ItemRow => !!r);
  rows.sort((a, b) => writeRank(a) - writeRank(b));
  for (const item of rows) {
    const id = item.id;
    const link = await ctx.db.select().from(itemLinks).where(linkKey({ item_id: id, sync_id: sync.id })).get();
    try {
      if ((await writeOne(ctx, sync, tasks, item, link)) === 'gone') await googleDeleted(ctx, sync, link!, item);
    } catch (err) {
      if (failureOf(err) !== 'transient') {
        await stopBinding(ctx, sync, err);
        return;
      }
      logTransient('lists push', err);
      if (link) await ctx.db.update(itemLinks).set({ synced_at: null }).where(linkKey(link));
    }
  }
}

/**
 * One change from Google to a linked item. `item` is the app's copy, `link` the binding's link to it. Echoes of our own
 * writes are skipped; the newer side wins per field; the winner's values then go to the other bindings.
 */
async function applyChange(ctx: SyncCtx, sync: SyncRow, link: LinkRow, item: ItemRow, t: TaskChange, parentId: string | null): Promise<void> {
  const { db } = ctx;
  const now = ctx.clock.now();
  if (t.deleted || t.cleared) {
    if (item.deleted_at) await db.delete(itemLinks).where(linkKey(link));
    else await googleDeleted(ctx, sync, link, item);
    return;
  }
  // a tombstone is not revived: its pending delete still runs in pushPending
  if (item.deleted_at) return;
  if (link.google_updated === t.updated_at) return;

  const title = t.title.trim();
  const notes = t.notes ?? null;
  const due = t.due ?? null;
  const reparented = (item.parent_id ?? null) !== parentId;
  const differs = item.title !== title || (item.notes ?? null) !== notes || (item.due ?? null) !== due || item.completed !== t.completed || reparented;
  if (t.updated_at > item.updated_at) {
    if (differs) {
      // a changed parent puts the item at the end of its new level
      const place = reparented ? { parent_id: parentId, position: await nextPosition(db, sync.list_id) } : {};
      await db.update(listItems).set({ title, notes, due, completed: t.completed, updated_at: t.updated_at, ...place }).where(eq(listItems.id, item.id));
      await db.update(itemLinks).set({ google_updated: t.updated_at, synced_at: now }).where(linkKey(link));
      await pushItems(ctx, sync.list_id, [item.id], sync.id);
      if (reparented) await mirrorPlacement(ctx, item.id, sync.id);
    } else {
      await db.update(itemLinks).set({ google_updated: t.updated_at, synced_at: now }).where(linkKey(link));
    }
    return;
  }
  // the app's copy is the newer one: it goes back to Google, to this binding as well
  await db.update(itemLinks).set({ google_updated: t.updated_at, synced_at: differs ? null : now }).where(linkKey(link));
  if (differs) {
    await pushItems(ctx, sync.list_id, [item.id]);
    if (reparented) await mirrorPlacement(ctx, item.id);
  }
}

/** A task in a bound Google list that no item links to: a new item at the end, shared to the other bindings. */
async function importTask(ctx: SyncCtx, sync: SyncRow, t: TaskChange, title: string, parentId: string | null): Promise<LinkRow> {
  const now = ctx.clock.now();
  const id = newId('li');
  // a shopping list files the new item by the dictionary and saved corrections (no AI in a pull); a to-do list has no aisle
  const list = await liveList(ctx.db, sync.list_id);
  const aisle = list && isShoppingList(list, ctx.household.groceryList) ? ((await lookupAisle(ctx.db, title)) ?? 'other') : null;
  await ctx.db.insert(listItems).values({
    id, list_id: sync.list_id, title, notes: t.notes, due: t.due, aisle, completed: t.completed, position: await nextPosition(ctx.db, sync.list_id),
    parent_id: parentId, created_by: null, created_at: now, updated_at: t.updated_at || now, deleted_at: null,
  });
  const link: LinkRow = { item_id: id, sync_id: sync.id, task_id: t.id, google_updated: t.updated_at, synced_at: now };
  await ctx.db.insert(itemLinks).values(link);
  await pushItems(ctx, sync.list_id, [id], sync.id);
  return link;
}

/** Google to the app: the changes since the last pass (everything on the first). */
async function pull(ctx: SyncCtx, sync: SyncRow, tasks: TasksProvider): Promise<void> {
  const { db } = ctx;
  const feed = await tasks.changes(sync.google_list_id, sync.last_pulled_at);
  // a parent before its subtasks, then Google's order
  const changes = [...feed].sort((a, b) => Number(!!a.parent) - Number(!!b.parent) || a.position - b.position);
  if (!changes.length) return;
  const parentOfTask = new Map(feed.map((t) => [t.id, t.parent ?? null]));
  const items = await allItems(db, sync.list_id);
  const byId = new Map(items.map((i) => [i.id, i]));
  const links = await linksOf(db, sync.id);
  const byTask = new Map(links.map((l) => [l.task_id, l]));
  const byItem = new Map(links.map((l) => [l.item_id, l]));
  /**
   * The app item a Google parent stands for. Only one level: a parent that is itself a subtask (in this feed, or already in
   * the app), one we do not know or that is gone, the task itself, or a task that has subtasks of its own all mean top level.
   */
  const parentFor = async (t: TaskChange, itemId: string | null): Promise<string | null> => {
    if (!t.parent || parentOfTask.get(t.parent)) return null;
    const pl = byTask.get(t.parent);
    if (!pl) return null;
    const p = await db.select().from(listItems).where(eq(listItems.id, pl.item_id)).get();
    if (!p || p.deleted_at || p.parent_id || p.id === itemId) return null;
    if (itemId && (await db.select({ id: listItems.id }).from(listItems).where(and(eq(listItems.parent_id, itemId), isNull(listItems.deleted_at))).get())) return null;
    return p.id;
  };
  for (const t of changes) {
    const link = byTask.get(t.id);
    if (link) {
      const item = byId.get(link.item_id);
      if (item) await applyChange(ctx, sync, link, (await db.select().from(listItems).where(eq(listItems.id, item.id)).get()) ?? item, t, await parentFor(t, item.id));
      else await db.delete(itemLinks).where(linkKey(link));
      continue;
    }
    if (t.deleted || t.cleared) continue;
    const title = t.title.trim();
    if (!title) continue;
    const match = sync.last_pulled_at === null ? items.find((i) => !i.deleted_at && !byItem.has(i.id) && sameTitle(i.title, title)) : undefined;
    if (match) {
      const fresh: LinkRow = { item_id: match.id, sync_id: sync.id, task_id: t.id, google_updated: null, synced_at: null };
      await db.insert(itemLinks).values(fresh);
      byItem.set(match.id, fresh);
      await applyChange(ctx, sync, fresh, match, t, await parentFor(t, match.id));
      continue;
    }
    byTask.set(t.id, await importTask(ctx, sync, t, title, await parentFor(t, null)));
  }
}

/** The app to Google: every item with no task here yet, or whose last write failed, and every tombstone with a task left. */
async function pushPending(ctx: SyncCtx, sync: SyncRow, tasks: TasksProvider): Promise<void> {
  const items = (await allItems(ctx.db, sync.list_id)).sort((a, b) => writeRank(a) - writeRank(b));
  const links = new Map((await linksOf(ctx.db, sync.id)).map((l) => [l.item_id, l]));
  for (const item of items) {
    const link = links.get(item.id);
    const pending = item.deleted_at ? !!link : !link || link.synced_at === null;
    if (!pending) continue;
    try {
      if ((await writeOne(ctx, sync, tasks, item, link)) === 'gone') await googleDeleted(ctx, sync, link!, item);
    } catch (err) {
      if (failureOf(err) !== 'transient') throw err;
      logTransient('lists push', err);
      if (link) await ctx.db.update(itemLinks).set({ synced_at: null }).where(linkKey(link));
    }
  }
}

/**
 * One pass for one binding: pull, then push what is pending, then record the pass. The first pass of a binding also
 * matches tasks to items by title. A disconnect or a gone list stops the binding; anything else is retried next pass.
 * Never throws.
 */
export async function syncBinding(ctx: SyncCtx, sync: SyncRow): Promise<void> {
  const now = ctx.clock.now();
  const tasks = tasksOf(ctx, sync.member_id);
  try {
    if (!(await tasks.lists()).some((l) => l.id === sync.google_list_id)) throw new ListGone();
    await pull(ctx, sync, tasks);
    await pushPending(ctx, sync, tasks);
    await ctx.db.update(listSyncs).set({ status: 'active', error: null, last_pulled_at: now }).where(eq(listSyncs.id, sync.id));
  } catch (err) {
    if (failureOf(err) === 'transient') logTransient('lists sync', err);
    else await stopBinding(ctx, sync, err);
  }
}

/**
 * The cron pass (every 5 minutes; wired in index.ts). The migration runs first (once). Then every binding of a list that
 * is not archived, for a member who is still in the household. A binding stopped for a gone list waits for a new choice;
 * one stopped for a disconnect resumes as soon as Google answers again. Never throws.
 */
export async function syncLists(env: Env, db: Db, household: HouseholdConfig, providers: Providers): Promise<void> {
  await runListsPass({ env, db, household, clock: providers.clock });
}

/** The pass itself (syncLists, with its context). */
export async function runListsPass(ctx: SyncCtx): Promise<void> {
  const { db, household } = ctx;
  try {
    await migrateLists(ctx);
  } catch (err) {
    logTransient('lists migration', err);
  }
  const rows = await db.select({ sync: listSyncs }).from(listSyncs)
    .innerJoin(lists, eq(lists.id, listSyncs.list_id))
    .where(isNull(lists.archived_at))
    .all();
  for (const { sync } of rows) {
    if (sync.status === 'paused' || !memberById(household, sync.member_id)) continue;
    if (sync.status === 'error' && sync.error !== DISCONNECTED) continue;
    await syncBinding(ctx, sync);
  }
}

/** The bindings of the given lists (used by the archive): their links and their rows are removed; Google is not touched. */
export async function unlinkLists(db: Db, listIds: string[]): Promise<void> {
  if (!listIds.length) return;
  const syncs = await db.select({ id: listSyncs.id }).from(listSyncs).where(inArray(listSyncs.list_id, listIds));
  for (const s of syncs) await unlinkSyncId(db, s.id);
}

/** Removes one binding and its links. Google is not touched (unlink only; the Google list stays). */
export async function unlinkSyncId(db: Db, syncId: string): Promise<void> {
  await db.delete(itemLinks).where(eq(itemLinks.sync_id, syncId));
  await db.delete(listSyncs).where(eq(listSyncs.id, syncId));
}
