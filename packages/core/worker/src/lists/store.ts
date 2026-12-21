import { and, asc, eq, gte, isNotNull, isNull, lt, lte, max, min, ne, or, type SQL } from 'drizzle-orm';
import type { AisleId, DueTask, ListSort, TaskItem, TaskListInfo } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import { AISLE_IDS, aisleFrom, isAisleId, loadOverrides, normalizeName, validAisleOrder } from './aisles.ts';

const { lists, listItems, listSyncs, itemLinks } = schema;

export type ListRow = typeof lists.$inferSelect;
export type ItemRow = typeof listItems.$inferSelect;
export type SyncRow = typeof listSyncs.$inferSelect;
export type LinkRow = typeof itemLinks.$inferSelect;

/** A new id: the prefix and 12 hex digits. */
export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** The item as the API shows it. `aisle` is given for items of shopping lists only (see withAisles), so to-do items never carry one. */
export const toItem = (r: ItemRow, aisle?: AisleId): TaskItem => ({
  id: r.id, list_id: r.list_id, title: r.title, notes: r.notes, due: r.due ?? null, starred: !!r.starred, completed: r.completed, position: r.position,
  created_at: r.created_at, ...(aisle ? { aisle } : {}), ...(r.parent_id ? { parent_id: r.parent_id } : {}),
});

/** A list is a shopping list when its kind says so or it is the household's grocery list (which is always shown as one). */
export const isShoppingList = (l: Pick<ListRow, 'id' | 'kind'>, grocery: string): boolean => l.id === grocery || l.kind === 'shopping';

/**
 * Items of a shopping list with their aisle. The household's saved correction for the name (or the AI's cached answer)
 * wins, then the aisle stored on the item, then the dictionary, else 'other'. One query for all the names; never calls AI.
 */
export async function withAisles(db: Db, rows: ItemRow[]): Promise<TaskItem[]> {
  const overrides = await loadOverrides(db, rows.map((r) => normalizeName(r.title)));
  return rows.map((r) => {
    const name = normalizeName(r.title);
    const stored = r.aisle && isAisleId(r.aisle) ? r.aisle : null;
    return toItem(r, overrides.get(name) ?? stored ?? aisleFrom(overrides, r.title) ?? 'other');
  });
}

/** One item of a shopping list or a to-do list, as the API shows it. */
export async function itemView(db: Db, list: Pick<ListRow, 'id' | 'kind'>, grocery: string, row: ItemRow): Promise<TaskItem> {
  const item = isShoppingList(list, grocery) ? (await withAisles(db, [row]))[0]! : toItem(row);
  const subs = row.parent_id ? [] : await db.select({ completed: listItems.completed }).from(listItems)
    .where(and(eq(listItems.list_id, row.list_id), eq(listItems.parent_id, row.id), isNull(listItems.deleted_at))).all();
  return subs.length ? { ...item, subtask_total: subs.length, subtask_done: subs.filter((s) => s.completed).length } : item;
}

const byOrder = (a: TaskItem, b: TaskItem) => a.position - b.position || (a.created_at ?? 0) - (b.created_at ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A parent and its subtasks: the unit the sorts below move around. `rows` is the parent first, then what is shown under it. */
interface Unit { head: TaskItem; rows: TaskItem[]; open: boolean }

/**
 * The items of a list in display order for its sort, as a tree (one level): every top-level item is followed by its
 * subtasks, open ones first, then ticked ones, each by position. Open families come before ticked ones; a family is open
 * while the parent or any subtask is unticked. Parents get subtask_total / subtask_done. A subtask with no live parent in
 * `items` is treated (and sent) as top level.
 *  - manual: top level by position.
 *  - due: top level by its own date, else by the earliest date among its subtasks; no date last, then position.
 *  - aisle (shopping lists, items carry `aisle`): families grouped by the parent's aisle in the list's aisle order, by
 *    position inside an aisle. A parent whose aisle is Other is flattened: its subtasks become units of their own, filed
 *    by their own names, and carry `parent_title`. Without aisles (a to-do list) it falls back to manual.
 */
export function orderItems(items: TaskItem[], sort: ListSort, aisleOrder: AisleId[] | null = null): TaskItem[] {
  const topIds = new Set(items.filter((i) => !i.parent_id).map((i) => i.id));
  const subsOf = new Map<string, TaskItem[]>();
  const tops: TaskItem[] = [];
  for (const i of items) {
    if (i.parent_id && topIds.has(i.parent_id)) subsOf.set(i.parent_id, [...(subsOf.get(i.parent_id) ?? []), i]);
    else tops.push(i.parent_id ? { ...i, parent_id: null } : i);
  }
  const byAisle = sort === 'aisle' && tops.some((t) => t.aisle);
  const units: Unit[] = [];
  for (const t of tops) {
    const subs = (subsOf.get(t.id) ?? []).sort(byOrder);
    const parent = subs.length ? { ...t, subtask_total: subs.length, subtask_done: subs.filter((s) => s.completed).length } : t;
    if (byAisle && subs.length && (t.aisle ?? 'other') === 'other') {
      units.push({ head: parent, rows: [parent], open: !t.completed });
      for (const s of subs) units.push({ head: s, rows: [{ ...s, parent_title: t.title }], open: !s.completed });
      continue;
    }
    const shown = [...subs.filter((s) => !s.completed), ...subs.filter((s) => s.completed)];
    units.push({ head: parent, rows: [parent, ...shown], open: !t.completed || subs.some((s) => !s.completed) });
  }
  const dateOf = (u: Unit): string | null => {
    const dates = u.rows.map((r) => r.due).filter((d): d is string => !!d);
    return u.head.due ?? (dates.length ? dates.reduce((m, d) => (d < m ? d : m)) : null);
  };
  const order = aisleOrder ?? AISLE_IDS;
  const rank = (u: Unit) => (byAisle ? order.indexOf(u.head.aisle ?? 'other') : 0);
  const cmp = (a: Unit, b: Unit): number => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (byAisle) {
      const r = rank(a) - rank(b);
      if (r) return r;
    } else if (sort === 'due') {
      const da = dateOf(a);
      const db = dateOf(b);
      if (da !== db) return da === null ? 1 : db === null ? -1 : da < db ? -1 : 1;
    }
    return byOrder(a.head, b.head);
  };
  return units.sort(cmp).flatMap((u) => u.rows);
}

/** The list as the API shows it. The household's grocery list (its setting) is always 'shopping'. */
export const toInfo = (r: ListRow, openCount: number, grocery: string): TaskListInfo => ({
  id: r.id,
  title: r.title,
  kind: r.id === grocery ? 'shopping' : r.kind,
  color: r.color,
  emoji: r.emoji,
  sort: r.sort ?? 'manual',
  aisle_order: r.aisle_order && validAisleOrder(r.aisle_order) ? r.aisle_order : null,
  open_count: openCount,
});

/** Lists that are not archived, in position order. */
export const liveLists = (db: Db) =>
  db.select().from(lists).where(isNull(lists.archived_at)).orderBy(asc(lists.position), asc(lists.created_at)).all();

/** One list that is not archived, or undefined. */
export const liveList = (db: Db, id: string) =>
  db.select().from(lists).where(and(eq(lists.id, id), isNull(lists.archived_at))).get();

/** Open items (not ticked, not deleted) per list id. */
export async function openCounts(db: Db): Promise<Map<string, number>> {
  const rows = await db.select({ list_id: listItems.list_id }).from(listItems)
    .where(and(isNull(listItems.deleted_at), eq(listItems.completed, false))).all();
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.list_id, (counts.get(r.list_id) ?? 0) + 1);
  return counts;
}

/** Open starred items of live to-do lists (the grocery list excluded), by list position, then item order. Items carry their list. */
export async function starredItems(db: Db, grocery: string): Promise<ItemRow[]> {
  const rows = await db.select({ item: listItems }).from(listItems)
    .innerJoin(lists, eq(lists.id, listItems.list_id))
    .where(and(
      isNull(listItems.deleted_at), eq(listItems.completed, false), eq(listItems.starred, true),
      isNull(lists.archived_at), eq(lists.kind, 'todo'), ne(lists.id, grocery),
    ))
    .orderBy(asc(lists.position), asc(lists.created_at), asc(listItems.position), asc(listItems.created_at), asc(listItems.id))
    .all();
  return rows.map((r) => r.item);
}

/**
 * Dated items of live to-do lists (the grocery list excluded) with their list's title, emoji and colour: due from `from`
 * to `to` inclusive (open and ticked), plus, with `overdue`, open ones due before `from`. By due date, list order, then
 * item order.
 */
export async function dueTasks(db: Db, grocery: string, from: string, to: string, overdue = false, openOnly = false): Promise<DueTask[]> {
  const inRange: SQL = and(gte(listItems.due, from), lte(listItems.due, to))!;
  const dated = overdue ? or(inRange, and(lt(listItems.due, from), eq(listItems.completed, false)))! : inRange;
  const rows = await db.select({ item: listItems, list: lists }).from(listItems)
    .innerJoin(lists, eq(lists.id, listItems.list_id))
    .where(and(
      isNull(listItems.deleted_at), isNotNull(listItems.due), dated,
      ...(openOnly ? [eq(listItems.completed, false)] : []),
      isNull(lists.archived_at), eq(lists.kind, 'todo'), ne(lists.id, grocery),
    ))
    .orderBy(asc(listItems.due), asc(lists.position), asc(lists.created_at), asc(listItems.position), asc(listItems.created_at), asc(listItems.id))
    .all();
  return rows.map((r) => ({ ...toItem(r.item), list_title: r.list.title, list_emoji: r.list.emoji, list_color: r.list.color }));
}

/**
 * The items a screen shows: open ones, then ticked ones, each by position, then created_at, then id (a total order, so
 * ties never reshuffle). Tombstones are left out. The client sorts the same way (screens/lists/Lists.tsx).
 */
export const liveItems = (db: Db, listId: string) =>
  db.select().from(listItems)
    .where(and(eq(listItems.list_id, listId), isNull(listItems.deleted_at)))
    .orderBy(asc(listItems.completed), asc(listItems.position), asc(listItems.created_at), asc(listItems.id))
    .all();

/** One live item of a list, or undefined. */
export const liveItem = (db: Db, listId: string, itemId: string) =>
  db.select().from(listItems).where(and(eq(listItems.id, itemId), eq(listItems.list_id, listId), isNull(listItems.deleted_at))).get();

/** Every item of a list, tombstones included (the sync needs them: a tombstone's task still has to go). */
export const allItems = (db: Db, listId: string) => db.select().from(listItems).where(eq(listItems.list_id, listId)).all();

/** The position after everything on the list, tombstones included, so positions are never reused. */
export async function nextPosition(db: Db, listId: string): Promise<number> {
  const r = await db.select({ m: max(listItems.position) }).from(listItems).where(eq(listItems.list_id, listId)).get();
  return (r?.m ?? -1) + 1;
}

/** A position before every item of the list, so a new item lands first (Google puts a new task first too). */
export async function firstPosition(db: Db, listId: string): Promise<number> {
  const r = await db.select({ m: min(listItems.position) }).from(listItems).where(eq(listItems.list_id, listId)).get();
  return (r?.m ?? 1) - 1;
}

export const linkKey = (l: Pick<LinkRow, 'item_id' | 'sync_id'>) => and(eq(itemLinks.item_id, l.item_id), eq(itemLinks.sync_id, l.sync_id));

/** The links of one binding. */
export const linksOf = (db: Db, syncId: string) => db.select().from(itemLinks).where(eq(itemLinks.sync_id, syncId)).all();

/** Every binding of a list, any member, any status. */
export const syncsOf = (db: Db, listId: string) => db.select().from(listSyncs).where(eq(listSyncs.list_id, listId)).all();

/** The grocery list's id when the household setting names a live list, else the first live shopping list, else null. */
export async function groceryListIdOf(db: Db, household: { groceryList: string }): Promise<string | null> {
  const setting = household.groceryList;
  if (setting && (await liveList(db, setting))) return setting;
  // unset, or a stale value (an old Google Tasks id, an archived list): treated as unset
  return (await liveLists(db)).find((l) => l.kind === 'shopping')?.id ?? null;
}
