import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { etag } from 'hono/etag';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type {
  AisleId, BindListRequest, BulkAddItemsRequest, BulkAddItemsResponse, ClearCompletedResponse, MoveItemRequest, PatchItemResponse, ReorderListsRequest, ListResponse, ListsResponse, ListSyncInfo, ListSyncsResponse, DueTasksResponse, StarredResponse, SuggestionsResponse, TaskItem, TaskListInfo,
} from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { AppEnv } from '../env.ts';
import { adultOf, requireAdult } from '../auth/roles.ts';
import { requireFeature } from '../entitlements/guard.ts';
import { GoogleApiError } from '../google/api.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { ctxOf } from '../lists/ctx.ts';
import { pushItems, unlinkLists, unlinkSyncId } from '../lists/sync.ts';
import { bindList, toSyncInfo } from '../lists/syncs.ts';
import { suggestionsFor } from '../lists/suggest.ts';
import { PARENT_MESSAGES, addItem, aisleForList, moveItem, moveToList, placementProblem, parentProblem, pushMove, removeItem, subtasksOf } from '../lists/items.ts';
import { AISLE_IDS, isAisleId, saveOverride, validAisleOrder } from '../lists/aisles.ts';
import { dueTasks, firstPosition, isShoppingList, itemView, liveItem, liveItems, liveList, liveLists, newId, openCounts, orderItems, starredItems, toInfo, toItem, withAisles, type ItemRow } from '../lists/store.ts';
import { memberById } from '../household.ts';

const { listItems, listSyncs } = schema;

/**
 * Lists and their items, in the app (docs/design/per-user-sync.md). D1 is the source of truth; each adult can mirror a list
 * into their own Google Tasks (the syncs below), and the mirror is kept in step by lists/sync.ts.
 *  - GET    /api/lists                          (ListsResponse; etag)
 *  - POST   /api/lists                          {title, kind, emoji?, color?}  (201 TaskListInfo)
 *  - PUT    /api/lists/order                    {ids}: every live list in its new order (204)
 *  - GET    /api/lists/:id                      (ListResponse: open items, then ticked ones, each in position order; etag)
 *  - GET    /api/lists/starred                  open starred items of live to-do lists (StarredResponse; etag)
 *  - GET    /api/lists/due?from&to[&overdue=1]  dated items of live to-do lists in the range, max 62 days (DueTasksResponse; etag)
 *  - GET    /api/lists/:id/suggestions         "Buy again" for a shopping list: meal ingredients, due, often, recent, starter (SuggestionsResponse; etag)
 *  - PATCH  /api/lists/:id                      rename, kind, emoji, colour, sort ('manual' | 'due' | 'aisle'), aisle_order (every aisle once, 'other' last, or null)
 *  - DELETE /api/lists/:id                      archive: hidden from the lists, its syncs unlinked (Google lists stay); 409 for the grocery list
 *  - POST   /api/lists/:id/items               {title, notes?, due?, starred?, parent_id? (a subtask, at the end of its parent's), after_id? (a top-level item right after that open item)}  (201 TaskItem)
 *  - POST   /api/lists/:id/items/bulk          {titles: 1-100 titles, after_id?}: one block of open top-level items in the order given, at the top or right after after_id, all or nothing  (201 BulkAddItemsResponse)
 *  - PATCH  /api/lists/:id/items/:itemId       {title?, notes?, completed?, due?, starred?, aisle? (shopping lists: files the item and remembers the name), list_id? (moves the item to that list: it is a new item there, with its subtasks), parent_id? (subtask of that item, or null for top level)}
 *                                              (PatchItemResponse: ticking a parent ticks its subtasks and lists them in completed_subtask_ids; unticking ticks nothing)
 *  - POST   /api/lists/:id/items/:itemId/move  {after?, parent_id?}: one drop: under that parent, right after that sibling of its section (null = first); mirrored to Google with tasks.move (204)
 *  - DELETE /api/lists/:id/items/:itemId       removes the item and its subtasks (kept as tombstones, so a sync does not bring them back)
 *  - POST   /api/lists/:id/clear               removes ticked items (ClearCompletedResponse); a ticked parent with an unticked subtask stays
 *  - GET    /api/lists/:id/syncs               every adult's binding of the list (ListSyncsResponse)
 *  - PUT    /api/lists/:id/syncs/me            bind the caller's Google list, or {create: true} (ListSyncInfo)
 *  - DELETE /api/lists/:id/syncs/me            unlink the caller (the Google list is not touched)
 *
 * Every change to an item is pushed to each active binding of its list straight away (lists/sync.ts). Lists are shared with
 * the household: any signed-in session can use them, frames included.
 */
export const listsRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

const listParam = z.object({ id: z.string().min(1).max(120) });
const itemParam = z.object({ id: z.string().min(1).max(120), itemId: z.string().min(1).max(120) });
const aisleId = z.enum(AISLE_IDS as [AisleId, ...AisleId[]]);
const kind = z.enum(['shopping', 'todo']);
const colour = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const createBody = z.object({
  title: z.string().trim().min(1).max(120),
  kind,
  emoji: z.string().max(32).nullable().optional(),
  color: colour.nullable().optional(),
});
const patchListBody = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    kind: kind.optional(),
    emoji: z.string().max(32).nullable().optional(),
    color: colour.nullable().optional(),
    sort: z.enum(['manual', 'due', 'aisle']).optional(),
    aisle_order: z.array(aisleId).nullable().optional()
      .refine((o) => o == null || validAisleOrder(o), "aisle_order must name every aisle once, with 'other' last"),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'due must be YYYY-MM-DD');
const addItemBody = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(1000).optional(),
  due: dateStr.nullable().optional(),
  starred: z.boolean().optional(),
  parent_id: z.string().min(1).max(120).optional(),
  after_id: z.string().min(1).max(120).optional(),
});
const bulkAddBody = z.object({
  titles: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
  after_id: z.string().min(1).max(120).optional(),
});
const itemRef = z.string().min(1).max(120);
const patchItemBody = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    completed: z.boolean().optional(),
    due: dateStr.nullable().optional(),
    starred: z.boolean().optional(),
    aisle: aisleId.optional(),
    list_id: z.string().min(1).max(120).optional(),
    parent_id: itemRef.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');
const moveBody = z
  .object({ after: itemRef.nullable().optional(), parent_id: itemRef.nullable().optional() })
  .refine((b) => b.after !== undefined || b.parent_id !== undefined, 'after or parent_id is needed');
const bindBody = z.union([z.object({ google_list_id: z.string().min(1).max(200) }), z.object({ create: z.literal(true) })]);

/** 400 with a code and the first problem. */
const badRequest = (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error?.issues[0]?.message ?? 'invalid' }, 400);
};

const notFound = (c: Ctx) => c.json({ error: 'not_found' }, 404);

/** Polled reads: the browser keeps its copy and revalidates, so an unchanged poll is a 304. */
const revalidate = (c: Ctx) => c.header('cache-control', 'private, no-cache');

/** The session's member, for who made a change. Null for a frame. */
const actor = (c: Ctx) => c.var.session?.member_id ?? null;

/** A Google failure on a bind: 409 when the caller's Google is not connected, 502 when Google did not answer. */
function googleFailure(c: Ctx, err: unknown) {
  if (err instanceof GoogleNotConnected) return c.json({ error: 'not_connected', message: 'Connect Google first.' }, 409);
  if (err instanceof GoogleApiError) return c.json({ error: 'google_unavailable', message: 'Google did not answer. Try again.' }, 502);
  throw err;
}

listsRoutes.get('/', etag(), async (c) => {
  revalidate(c);
  const counts = await openCounts(c.var.db);
  const grocery = c.var.household.groceryList;
  const starred_count = (await starredItems(c.var.db, grocery)).length;
  const body: ListsResponse = { lists: (await liveLists(c.var.db)).map((l) => toInfo(l, counts.get(l.id) ?? 0, grocery)), starred_count };
  return c.json(body);
});

const dueQuery = z.object({
  from: dateStr, to: dateStr, overdue: z.enum(['0', '1']).optional(),
}).refine((q) => q.from <= q.to, 'from is after to')
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 62 * 86_400_000, 'range is longer than 62 days');

/** Dated to-dos for the Calendar (and overdue ones, with ?overdue=1). Before /:id so it is not read as a list id. */
listsRoutes.get('/due', etag(), zValidator('query', dueQuery, badRequest), async (c) => {
  revalidate(c);
  const q = c.req.valid('query');
  const body: DueTasksResponse = { items: await dueTasks(c.var.db, c.var.household.groceryList, q.from, q.to, q.overdue === '1') };
  return c.json(body);
});

/** Open starred items of every live to-do list, by list order then item order. Before /:id so it is not read as a list id. */
listsRoutes.get('/starred', etag(), async (c) => {
  revalidate(c);
  const body: StarredResponse = { items: (await starredItems(c.var.db, c.var.household.groceryList)).map((r) => toItem(r)) };
  return c.json(body);
});

listsRoutes.post('/', zValidator('json', createBody, badRequest), async (c) => {
  const b = c.req.valid('json');
  const db = c.var.db;
  const position = (await liveLists(db)).reduce((m, l) => Math.max(m, l.position + 1), 0);
  const row = {
    id: newId('l'), title: b.title, kind: b.kind, sort: 'manual' as const, aisle_order: null, color: b.color ?? null, emoji: b.emoji ?? null, position,
    created_by: actor(c), created_at: c.var.providers.clock.now(), archived_at: null,
  };
  await db.insert(schema.lists).values(row);
  const body: TaskListInfo = toInfo(row, 0, c.var.household.groceryList);
  return c.json(body, 201);
});

/** PUT /api/lists/order: the new order of every live list. The ids must be exactly the live lists, each once. */
listsRoutes.put('/order', zValidator('json', z.object({ ids: z.array(z.string().min(1).max(120)).min(1).max(200) }), badRequest), async (c) => {
  const b: ReorderListsRequest = c.req.valid('json');
  const db = c.var.db;
  const live = (await liveLists(db)).map((l) => l.id);
  const wanted = new Set(b.ids);
  if (wanted.size !== b.ids.length || wanted.size !== live.length || live.some((id) => !wanted.has(id))) {
    return c.json({ error: 'invalid_request', message: 'ids must name every list once, and only lists that exist' }, 400);
  }
  const writes = b.ids.map((id, position) => db.update(schema.lists).set({ position }).where(eq(schema.lists.id, id)));
  await db.batch(writes as [(typeof writes)[number], ...(typeof writes)[number][]]);
  return c.body(null, 204);
});

listsRoutes.get('/:id', etag(), zValidator('param', listParam, badRequest), async (c) => {
  revalidate(c);
  const { id } = c.req.valid('param');
  const list = await liveList(c.var.db, id);
  if (!list) return notFound(c);
  const rows = await liveItems(c.var.db, id);
  const unordered = isShoppingList(list, c.var.household.groceryList) ? await withAisles(c.var.db, rows) : rows.map((r) => toItem(r));
  const items = orderItems(unordered, list.sort ?? 'manual', list.aisle_order && validAisleOrder(list.aisle_order) ? list.aisle_order : null);
  const open = items.filter((i) => !i.completed).length;
  const body: ListResponse = { list: toInfo(list, open, c.var.household.groceryList), items };
  return c.json(body);
});

listsRoutes.get('/:id/suggestions', etag(), zValidator('param', listParam, badRequest), async (c) => {
  revalidate(c);
  const { id } = c.req.valid('param');
  const list = await liveList(c.var.db, id);
  if (!list) return notFound(c);
  const body: SuggestionsResponse = { suggestions: await suggestionsFor(c.var.db, c.var.household, list, c.var.providers.clock.now()) };
  return c.json(body);
});

listsRoutes.patch('/:id', zValidator('param', listParam, badRequest), zValidator('json', patchListBody, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const list = await liveList(c.var.db, id);
  if (!list) return notFound(c);
  const b = c.req.valid('json');
  const set: Partial<typeof schema.lists.$inferInsert> = {};
  if (b.title !== undefined) set.title = b.title;
  if (b.kind !== undefined) set.kind = b.kind;
  if (b.emoji !== undefined) set.emoji = b.emoji;
  if (b.color !== undefined) set.color = b.color;
  if (b.sort !== undefined) set.sort = b.sort;
  if (b.aisle_order !== undefined) set.aisle_order = b.aisle_order;
  await c.var.db.update(schema.lists).set(set).where(eq(schema.lists.id, id));
  const counts = await openCounts(c.var.db);
  const updated = { ...list, ...set };
  const body: TaskListInfo = toInfo(updated, counts.get(id) ?? 0, c.var.household.groceryList);
  return c.json(body);
});

listsRoutes.delete('/:id', zValidator('param', listParam, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  if (!(await liveList(c.var.db, id))) return notFound(c);
  // the household's grocery list cannot be archived: the grocery setting would point at nothing
  if (c.var.household.groceryList === id) {
    return c.json({ error: 'grocery_list', message: 'Pick another grocery list first' }, 409);
  }
  await unlinkLists(c.var.db, [id]);
  await c.var.db.update(schema.lists).set({ archived_at: c.var.providers.clock.now() }).where(eq(schema.lists.id, id));
  return c.body(null, 204);
});

/**
 * The open top-level item a new top-level item goes right after, for `afterId`: a subtask stands for its parent (the new
 * item goes after the whole family, as moveItem does). Or why not: `afterId` must be a live item of this list, and the
 * new item is open, so its anchor must be open too (the lists show open and ticked items apart).
 */
function anchorFor(items: ItemRow[], afterId: string): { anchor: string } | { message: string } {
  const item = items.find((i) => i.id === afterId);
  if (!item) return { message: 'after_id must be another item of this list' };
  const top = item.parent_id ? items.find((i) => i.id === item.parent_id) : item;
  if (!top || top.completed) return { message: PARENT_MESSAGES.bad_target };
  return { anchor: top.id };
}

/**
 * Positions for `n` new open top-level items: right after `anchor` (an open top-level item), or above every item of the
 * list when there is none. Positions are REAL; when the gap after the anchor is too small for `n` more, the open
 * top-level items are renumbered in place (`renumber`), as moveItem does.
 */
async function blockPositions(
  db: Db, listId: string, items: ItemRow[], anchor: string | null, n: number,
): Promise<{ positions: number[]; renumber: { id: string; position: number }[] }> {
  const upTo = (n: number) => Array.from({ length: n }, (_, k) => k);
  if (!anchor) {
    // above every item (firstPosition is below all of them): the block keeps its order, ending just above the old top
    const top = await firstPosition(db, listId);
    return { positions: upTo(n).map((k) => top - (n - 1 - k)), renumber: [] };
  }
  // the open top-level items in list order (liveItems is open first, then by position)
  const section = items.filter((i) => !i.parent_id && !i.completed);
  const at = section.findIndex((i) => i.id === anchor);
  const prev = section[at]!.position;
  const next = section[at + 1]?.position;
  if (next === undefined) return { positions: upTo(n).map((k) => prev + 1 + k), renumber: [] };
  const step = (next - prev) / (n + 1);
  if (step > 1e-6) return { positions: upTo(n).map((k) => prev + step * (k + 1)), renumber: [] };
  // no room between the anchor and the next item: renumber the open section, the block in place after the anchor
  const base = section[0]!.position;
  // the section's items keep their order; the ones after the anchor move up by n to make room for the block
  return {
    positions: upTo(n).map((k) => base + at + 1 + k),
    renumber: section.map((item, index) => ({ id: item.id, position: base + (index > at ? index + n : index) })),
  };
}

/**
 * Adds open top-level items, in order, right after `anchor` (null = above every item): one batch for the rows and any
 * renumbering, then the push. The push places each new task in Google right after the task before it (lists/sync.ts
 * placeInGoogle), so the order holds without a move.
 */
async function addBlock(
  c: Ctx, listId: string, live: ItemRow[], anchor: string | null, drafts: { title: string; notes: string | null; due: string | null; starred: boolean }[],
): Promise<ItemRow[]> {
  const db = c.var.db;
  const ctx = ctxOf(c);
  const now = c.var.providers.clock.now();
  const { positions, renumber } = await blockPositions(db, listId, live, anchor, drafts.length);
  const rows: ItemRow[] = [];
  for (const [k, d] of drafts.entries()) {
    rows.push({
      id: newId('li'), list_id: listId, title: d.title, notes: d.notes, starred: d.starred, due: d.due, aisle: await aisleForList(ctx, listId, d.title), completed: false,
      position: positions[k]!, parent_id: null, created_by: actor(c), created_at: now, updated_at: now, deleted_at: null,
    });
  }
  const writes = [
    ...renumber.map((r) => db.update(schema.listItems).set({ position: r.position }).where(eq(schema.listItems.id, r.id))),
    ...rows.map((r) => db.insert(schema.listItems).values(r)),
  ];
  await db.batch(writes as [(typeof writes)[number], ...(typeof writes)[number][]]);
  await pushItems(ctx, listId, rows.map((r) => r.id));
  return rows;
}

listsRoutes.post('/:id/items', zValidator('param', listParam, badRequest), zValidator('json', addItemBody, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const list = await liveList(c.var.db, id);
  if (!list) return notFound(c);
  const b = c.req.valid('json');
  if (b.parent_id && b.after_id) {
    return c.json({ error: 'invalid_request', message: 'after_id cannot go with parent_id: a subtask goes at the end of its parent' }, 400);
  }
  const live = await liveItems(c.var.db, id);
  if (b.parent_id) {
    const problem = parentProblem(live, null, b.parent_id);
    if (problem) return c.json({ error: 'invalid_request', message: PARENT_MESSAGES[problem] }, 400);
  }
  let anchor: string | null = null;
  if (b.after_id) {
    const found = anchorFor(live, b.after_id);
    if ('message' in found) return c.json({ error: 'invalid_request', message: found.message }, 400);
    anchor = found.anchor;
  }
  if (anchor) {
    const [row] = await addBlock(c, id, live, anchor, [{ title: b.title, notes: b.notes ?? null, due: b.due ?? null, starred: b.starred ?? false }]);
    const body: TaskItem = await itemView(c.var.db, list, c.var.household.groceryList, row!);
    return c.json(body, 201);
  }
  const row = await addItem(ctxOf(c), id, b.title, b.notes, actor(c), { due: b.due, starred: b.starred, parent_id: b.parent_id });
  const body: TaskItem = await itemView(c.var.db, list, c.var.household.groceryList, row);
  return c.json(body, 201);
});

/**
 * POST /api/lists/:id/items/bulk: a block of new open top-level items, in the order given, at the top of the list or right
 * after `after_id`. One batch for the whole block (all or nothing), then the push to the bindings, which also places the
 * block in Google in that order.
 */
listsRoutes.post('/:id/items/bulk', zValidator('param', listParam, badRequest), zValidator('json', bulkAddBody, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const list = await liveList(c.var.db, id);
  if (!list) return notFound(c);
  const b: BulkAddItemsRequest = c.req.valid('json');
  const db = c.var.db;
  const live = await liveItems(db, id);
  let anchor: string | null = null;
  if (b.after_id) {
    const found = anchorFor(live, b.after_id);
    if ('message' in found) return c.json({ error: 'invalid_request', message: found.message }, 400);
    anchor = found.anchor;
  }
  const rows = await addBlock(c, id, live, anchor, b.titles.map((title) => ({ title, notes: null, due: null, starred: false })));
  const items: TaskItem[] = [];
  for (const r of rows) items.push(await itemView(db, list, c.var.household.groceryList, r));
  const body: BulkAddItemsResponse = { items };
  return c.json(body, 201);
});

listsRoutes.patch(
  '/:id/items/:itemId',
  zValidator('param', itemParam, badRequest),
  zValidator('json', patchItemBody, badRequest),
  async (c) => {
    const { id, itemId } = c.req.valid('param');
    const list = await liveList(c.var.db, id);
    if (!list) return notFound(c);
    const item = await liveItem(c.var.db, id, itemId);
    if (!item) return notFound(c);
    const b = c.req.valid('json');
    const target = b.list_id !== undefined && b.list_id !== id ? b.list_id : null;
    const targetList = target ? await liveList(c.var.db, target) : undefined;
    if (target && !targetList) return notFound(c);
    const grocery = c.var.household.groceryList;
    const destination = targetList ?? list;
    const shopping = isShoppingList(destination, grocery);
    if (b.aisle !== undefined && !shopping) return c.json({ error: 'invalid_request', message: 'aisle is only for items of a shopping list' }, 400);
    if (target && b.parent_id) return c.json({ error: 'invalid_request', message: 'parent_id cannot go with list_id: the item moves to the other list as a top-level item' }, 400);
    const reparent = b.parent_id !== undefined && !target && b.parent_id !== (item.parent_id ?? null);
    if (reparent && b.parent_id) {
      const problem = parentProblem(await liveItems(c.var.db, id), item, b.parent_id);
      if (problem) return c.json({ error: 'invalid_request', message: PARENT_MESSAGES[problem] }, 400);
    }
    const set: Partial<typeof listItems.$inferInsert> = { updated_at: c.var.providers.clock.now() };
    if (b.title !== undefined) set.title = b.title;
    if (b.notes !== undefined) set.notes = b.notes;
    if (b.completed !== undefined) set.completed = b.completed;
    if (b.due !== undefined) set.due = b.due;
    if (b.starred !== undefined) set.starred = b.starred;
    if (target) {
      // other edits in the same request land on the item first, then it moves (new id in the target list)
      const edited = { ...item, ...set };
      const moved = await moveToList(ctxOf(c), edited, target, b.aisle);
      if (b.aisle !== undefined) await saveOverride(c.var.db, edited.title, b.aisle, set.updated_at!);
      const body: TaskItem = await itemView(c.var.db, destination, grocery, moved);
      return c.json(body);
    }
    if (shopping) {
      if (b.aisle !== undefined) {
        // the household's correction: this item now, and every item of that name on any shopping list from here on
        set.aisle = b.aisle;
        await saveOverride(c.var.db, b.title ?? item.title, b.aisle, set.updated_at!);
      } else if (b.title !== undefined && b.title !== item.title) {
        set.aisle = await aisleForList(ctxOf(c), id, b.title);
      }
    }
    const ctx = ctxOf(c);
    // ticking a parent ticks its open subtasks in the same transaction (the ids go back for the client's Undo)
    const ticked = b.completed === true && !item.parent_id ? (await subtasksOf(c.var.db, id, itemId)).filter((s) => !s.completed).map((s) => s.id) : [];
    const writes = [
      c.var.db.update(listItems).set(set).where(eq(listItems.id, itemId)),
      ...(ticked.length ? [c.var.db.update(listItems).set({ completed: true, updated_at: set.updated_at! }).where(inArray(listItems.id, ticked))] : []),
    ];
    await c.var.db.batch(writes as [(typeof writes)[number], ...(typeof writes)[number][]]);
    await pushItems(ctx, id, [itemId, ...ticked]);
    let row = { ...item, ...set } as typeof item;
    if (reparent) {
      // a new parent appends to its subtasks; going to top level lands right after the old parent's subtasks
      const out = await moveItem(ctx, id, itemId, undefined, b.parent_id);
      if (out === 'bad_target') return c.json({ error: 'invalid_request', message: PARENT_MESSAGES.bad_target }, 400);
      await pushMove(ctx, id, itemId, out.previous, out.parent);
      row = (await liveItem(c.var.db, id, itemId))!;
    }
    const body: PatchItemResponse = { ...(await itemView(c.var.db, list, grocery, row)), ...(ticked.length ? { completed_subtask_ids: ticked } : {}) };
    return c.json(body);
  },
);

listsRoutes.post(
  '/:id/items/:itemId/move',
  zValidator('param', itemParam, badRequest),
  zValidator('json', moveBody, badRequest),
  async (c) => {
    const { id, itemId } = c.req.valid('param');
    if (!(await liveList(c.var.db, id))) return notFound(c);
    if (!(await liveItem(c.var.db, id, itemId))) return notFound(c);
    const b: MoveItemRequest = c.req.valid('json');
    const ctx = ctxOf(c);
    const problem = await placementProblem(c.var.db, id, itemId, b.parent_id);
    if (problem) return c.json({ error: 'invalid_request', message: PARENT_MESSAGES[problem] }, 400);
    const out = await moveItem(ctx, id, itemId, b.after, b.parent_id);
    if (out === 'bad_target') return c.json({ error: 'invalid_request', message: PARENT_MESSAGES.bad_target }, 400);
    await pushMove(ctx, id, itemId, out.previous, out.parent);
    return c.body(null, 204);
  },
);

listsRoutes.delete('/:id/items/:itemId', zValidator('param', itemParam, badRequest), async (c) => {
  const { id, itemId } = c.req.valid('param');
  if (!(await liveList(c.var.db, id))) return notFound(c);
  const item = await liveItem(c.var.db, id, itemId);
  if (!item) return notFound(c);
  await removeItem(ctxOf(c), id, item);
  return c.body(null, 204);
});

listsRoutes.post('/:id/clear', zValidator('param', listParam, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  if (!(await liveList(c.var.db, id))) return notFound(c);
  const live = await liveItems(c.var.db, id);
  // a ticked parent with an unticked subtask stays: clearing it would take the open subtask with it
  const holding = new Set(live.filter((i) => i.parent_id && !i.completed).map((i) => i.parent_id!));
  const ticked = live.filter((i) => i.completed && !holding.has(i.id)).map((i) => i.id);
  if (ticked.length) {
    const now = c.var.providers.clock.now();
    await c.var.db.update(listItems).set({ deleted_at: now, updated_at: now }).where(inArray(listItems.id, ticked));
    await pushItems(ctxOf(c), id, ticked);
  }
  const body: ClearCompletedResponse = { removed: ticked.length };
  return c.json(body);
});

// ---- syncs: each adult's Google Tasks list for this app list ------------------------------------------

listsRoutes.get('/:id/syncs', zValidator('param', listParam, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  if (!(await liveList(c.var.db, id))) return notFound(c);
  const h = c.var.household;
  const syncs = (await c.var.db.select().from(listSyncs).where(eq(listSyncs.list_id, id)).all())
    .filter((s) => memberById(h, s.member_id))
    .map((s) => toSyncInfo(s, h));
  const body: ListSyncsResponse = { syncs };
  return c.json(body);
});

listsRoutes.put('/:id/syncs/me', requireAdult, requireFeature('google_tasks'), zValidator('param', listParam, badRequest), zValidator('json', bindBody, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const list = await liveList(c.var.db, id);
  if (!list) return notFound(c);
  const me = adultOf(c)!;
  const target: BindListRequest = c.req.valid('json');
  try {
    const out = await bindList(ctxOf(c), list, me.id, target);
    if (out === 'not_found') return c.json({ error: 'not_found', message: 'That Google list is no longer in Google Tasks.' }, 404);
    if (out === 'in_use') {
      return c.json({ error: 'list_in_use', message: 'That Google list already syncs with another list or chore sync.' }, 409);
    }
    const body: ListSyncInfo = toSyncInfo(out.sync, c.var.household);
    return c.json(body, 200);
  } catch (err) {
    return googleFailure(c, err);
  }
});

listsRoutes.delete('/:id/syncs/me', requireAdult, zValidator('param', listParam, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const me = adultOf(c)!;
  const sync = await c.var.db.select().from(listSyncs)
    .where(and(eq(listSyncs.list_id, id), eq(listSyncs.member_id, me.id))).get();
  if (!sync) return notFound(c);
  await unlinkSyncId(c.var.db, sync.id);
  return c.body(null, 204);
});
