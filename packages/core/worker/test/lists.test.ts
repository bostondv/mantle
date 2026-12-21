import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ClearCompletedResponse, DueTasksResponse, ListResponse, ListsResponse, TaskItem, TaskListInfo } from '@fd/shared';
import listsFixture from '../../../../fixtures/lists.json';
import { getDb, schema } from '../src/db/index.ts';
import { env, frameSignedIn, signedInRequest } from './helpers.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';

const db = getDb(env.DB);

describe('lists (the app is the source of truth)', () => {
  beforeEach(async () => {
    await resetLists();
    await seedAppLists();
  });

  it('GET /api/lists gives kind, colour, emoji and open counts, in position order', async () => {
    const as = await signedInRequest();
    const res = await as.get('/api/lists');
    expect(res.status).toBe(200);
    const body = await as.json<ListsResponse>(res);
    expect(body.lists.map((l) => l.id)).toEqual(['groceries', 'costco', 'hardware', 'weekend', 'gifts', 'packing']);
    expect(body.lists[0]).toEqual({ id: 'groceries', title: 'Groceries', kind: 'shopping', color: '#1FA36E', emoji: '🛒', sort: 'manual', aisle_order: null, open_count: 29 });
    // Weekend to-dos has six items, one of them ticked.
    expect(body.lists.find((l) => l.id === 'weekend')).toMatchObject({ kind: 'todo', open_count: 5 });
  });

  it('the household grocery list is always a shopping list, whatever its own kind; other lists keep theirs', async () => {
    await db.update(schema.lists).set({ kind: 'todo' }).where(eq(schema.lists.id, 'groceries'));
    await db.update(schema.lists).set({ kind: 'shopping' }).where(eq(schema.lists.id, 'weekend'));
    const as = await signedInRequest();
    const all = await as.json<ListsResponse>(await as.get('/api/lists'));
    expect(all.lists.find((l) => l.id === 'groceries')).toMatchObject({ kind: 'shopping' });
    expect(all.lists.find((l) => l.id === 'weekend')).toMatchObject({ kind: 'shopping' });
    const one = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(one.list.kind).toBe('shopping');
  });

  it('POST /api/lists creates a list for an adult and for a frame', async () => {
    const as = await signedInRequest('jamie');
    const res = await as.post('/api/lists', { title: 'Party', kind: 'todo', emoji: '🎉', color: '#E2508F' });
    expect(res.status).toBe(201);
    const created = await as.json<TaskListInfo>(res);
    expect(created).toEqual({ id: expect.any(String), title: 'Party', kind: 'todo', color: '#E2508F', emoji: '🎉', sort: 'manual', aisle_order: null, open_count: 0 });
    const all = await as.json<ListsResponse>(await as.get('/api/lists'));
    expect(all.lists.at(-1)).toMatchObject({ id: created.id, title: 'Party' });

    const frame = await frameSignedIn();
    expect((await frame.post('/api/lists', { title: 'Shed', kind: 'shopping' })).status).toBe(201);
  });

  it.each([
    ['a missing kind', { title: 'Party' }],
    ['an empty title', { title: '   ', kind: 'todo' }],
    ['an unknown kind', { title: 'Party', kind: 'chores' }],
    ['a bad colour', { title: 'Party', kind: 'todo', color: 'red' }],
  ])('POST /api/lists rejects %s with 400', async (_, body) => {
    const as = await signedInRequest();
    const res = await as.post('/api/lists', body);
    expect(res.status).toBe(400);
    expect(await as.json<{ error: string }>(res)).toMatchObject({ error: 'invalid_request' });
  });

  it('PATCH renames, changes kind, emoji and colour; null clears the emoji', async () => {
    const as = await signedInRequest();
    const res = await as.patch('/api/lists/gifts', { title: 'Presents', kind: 'shopping', emoji: null, color: '#000000' });
    expect(res.status).toBe(200);
    expect(await as.json<TaskListInfo>(res)).toMatchObject({ id: 'gifts', title: 'Presents', kind: 'shopping', emoji: null, color: '#000000' });
    const row = await db.select().from(schema.lists).where(eq(schema.lists.id, 'gifts')).get();
    expect(row).toMatchObject({ title: 'Presents', kind: 'shopping', emoji: null });
  });

  it('PATCH with nothing to change is 400; an unknown list is 404', async () => {
    const as = await signedInRequest();
    expect((await as.patch('/api/lists/gifts', {})).status).toBe(400);
    expect((await as.patch('/api/lists/nope', { title: 'x' })).status).toBe(404);
  });

  it('DELETE archives a list: it leaves the lists and its items stay in the database', async () => {
    const as = await signedInRequest();
    expect((await as.del('/api/lists/packing')).status).toBe(204);
    const all = await as.json<ListsResponse>(await as.get('/api/lists'));
    expect(all.lists.map((l) => l.id)).not.toContain('packing');
    expect((await as.get('/api/lists/packing')).status).toBe(404);
    expect((await as.post('/api/lists/packing/items', { title: 'Socks' })).status).toBe(404);
    expect((await as.del('/api/lists/packing')).status).toBe(404);
    const row = await db.select().from(schema.lists).where(eq(schema.lists.id, 'packing')).get();
    expect(row?.archived_at).not.toBeNull();
    expect(await db.select().from(schema.listItems).where(eq(schema.listItems.list_id, 'packing')).all()).toHaveLength(9);
  });

  it('GET /api/lists/:id gives open items in position order, ticked items last', async () => {
    const as = await signedInRequest();
    const res = await as.get('/api/lists/groceries');
    expect(res.status).toBe(200);
    const body = await as.json<ListResponse>(res);
    expect(body.list).toMatchObject({ id: 'groceries', open_count: 29 });
    expect(body.items).toHaveLength(32);
    expect(body.items.slice(0, 29).map((i) => i.id)).toEqual(listsFixture.items.filter((i) => i.list_id === 'groceries' && !i.completed).map((i) => i.id));
    expect(body.items.slice(29).map((i) => i.id)).toEqual(['groceries-21', 'groceries-22', 'groceries-23']);
    expect(body.items.slice(29).every((i) => i.completed)).toBe(true);
  });

  it('ticked items keep their position order, whatever order they were ticked in, and ticking does not move the open ones', async () => {
    const as = await signedInRequest();
    const before = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    const open = before.items.filter((i) => !i.completed).map((i) => i.id);
    const ticks = ['groceries-9', 'groceries-2', 'groceries-14'];
    for (const id of ticks) expect((await as.patch(`/api/lists/groceries/items/${id}`, { completed: true })).status).toBe(200);

    const after = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    const pos = new Map(after.items.map((i) => [i.id, i.position]));
    const checked = after.items.filter((i) => i.completed).map((i) => i.id);
    expect(checked).toEqual([...checked].sort((a, b) => pos.get(a)! - pos.get(b)!));
    expect(checked).toEqual(expect.arrayContaining(ticks));
    expect(after.items.filter((i) => !i.completed).map((i) => i.id)).toEqual(open.filter((id) => !ticks.includes(id)));

    // a reload gives the same order
    const again = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(again.items.map((i) => i.id)).toEqual(after.items.map((i) => i.id));
  });

  it('items at the same position are ordered by created_at, then id', async () => {
    const db2 = getDb(env.DB);
    await db2.insert(schema.lists).values({ id: 'ties', title: 'Ties', kind: 'todo', color: null, emoji: null, position: 9, created_by: null, created_at: 0, archived_at: null });
    const rows = [
      { id: 'tie-c', created_at: 20, completed: false },
      { id: 'tie-b', created_at: 10, completed: false },
      { id: 'tie-a', created_at: 10, completed: false },
      { id: 'tie-d', created_at: 5, completed: true },
    ];
    for (const r of rows) {
      await db2.insert(schema.listItems).values({ id: r.id, list_id: 'ties', title: r.id, notes: null, completed: r.completed, position: 0, created_by: null, created_at: r.created_at, updated_at: 0, deleted_at: null });
    }
    const as = await signedInRequest();
    const body = await as.json<ListResponse>(await as.get('/api/lists/ties'));
    expect(body.items.map((i) => i.id)).toEqual(['tie-a', 'tie-b', 'tie-c', 'tie-d']);
  });

  it('GET /api/lists/:id is 404 for an unknown list', async () => {
    const as = await signedInRequest();
    expect((await as.get('/api/lists/nope')).status).toBe(404);
  });

  it('POST items puts a new item first, above the ticked ones', async () => {
    const as = await signedInRequest();
    const res = await as.post('/api/lists/groceries/items', { title: 'Milk 2%', notes: 'the blue lid' });
    expect(res.status).toBe(201);
    const item = await as.json<TaskItem>(res);
    expect(item).toMatchObject({ list_id: 'groceries', title: 'Milk 2%', notes: 'the blue lid', completed: false });

    const body = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(body.items.findIndex((i) => i.id === item.id)).toBe(0);
    expect(body.list.open_count).toBe(30);
  });

  it.each([
    ['an empty title', '/api/lists/groceries/items', { title: '   ' }],
    ['a missing title', '/api/lists/groceries/items', {}],
    ['notes too long', '/api/lists/groceries/items', { title: 'x', notes: 'n'.repeat(1001) }],
  ])('POST rejects %s with 400', async (_, path, body) => {
    const as = await signedInRequest();
    const res = await as.post(path, body);
    expect(res.status).toBe(400);
    expect(await as.json<{ error: string }>(res)).toMatchObject({ error: 'invalid_request' });
  });

  it('POST items to an unknown list is 404', async () => {
    const as = await signedInRequest();
    expect((await as.post('/api/lists/nope/items', { title: 'x' })).status).toBe(404);
  });

  it('PATCH ticks an item, moving it below the open ones', async () => {
    const as = await signedInRequest();
    const res = await as.patch('/api/lists/groceries/items/groceries-1', { completed: true });
    expect(res.status).toBe(200);
    expect(await as.json<TaskItem>(res)).toMatchObject({ id: 'groceries-1', completed: true });

    const body = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(body.list.open_count).toBe(28);
    expect(body.items.findIndex((i) => i.id === 'groceries-1')).toBeGreaterThanOrEqual(19);
  });

  it('PATCH edits the title and notes', async () => {
    const as = await signedInRequest();
    const res = await as.patch('/api/lists/weekend/items/weekend-1', { title: 'Rake the back yard', notes: null });
    expect(res.status).toBe(200);
    expect(await as.json<TaskItem>(res)).toMatchObject({ title: 'Rake the back yard', notes: null });
  });

  it.each([
    ['an empty body', '/api/lists/groceries/items/groceries-1', {}],
    ['an empty title', '/api/lists/groceries/items/groceries-1', { title: '' }],
  ])('PATCH rejects %s with 400', async (_, path, body) => {
    const as = await signedInRequest();
    expect((await as.patch(path, body)).status).toBe(400);
  });

  it('PATCH and DELETE of an unknown item are 404', async () => {
    const as = await signedInRequest();
    expect((await as.patch('/api/lists/groceries/items/nope', { completed: true })).status).toBe(404);
    expect((await as.del('/api/lists/groceries/items/nope')).status).toBe(404);
  });

  it('DELETE removes an item, keeping a tombstone so a sync cannot bring it back', async () => {
    const as = await signedInRequest();
    expect((await as.del('/api/lists/groceries/items/groceries-5')).status).toBe(204);
    const body = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(body.items.some((i) => i.id === 'groceries-5')).toBe(false);
    expect(body.items).toHaveLength(31);
    const row = await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'groceries-5')).get();
    expect(row?.deleted_at).not.toBeNull();
    // a tombstone cannot be edited any more
    expect((await as.patch('/api/lists/groceries/items/groceries-5', { completed: true })).status).toBe(404);
  });

  it('POST clear tombstones ticked items only', async () => {
    const as = await signedInRequest();
    await as.patch('/api/lists/groceries/items/groceries-2', { completed: true });
    const res = await as.post('/api/lists/groceries/clear');
    expect(res.status).toBe(200);
    expect(await as.json<ClearCompletedResponse>(res)).toEqual({ removed: 4 });

    const body = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(body.items).toHaveLength(28);
    expect(body.items.some((i) => i.completed)).toBe(false);
    expect(body.list.open_count).toBe(28);
    const tomb = await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'groceries-21')).get();
    expect(tomb?.deleted_at).not.toBeNull();
  });

  it('POST clear on an unknown list is 404', async () => {
    const as = await signedInRequest();
    expect((await as.post('/api/lists/nope/clear')).status).toBe(404);
  });

  it('GET has an etag and answers 304 while nothing changes', async () => {
    const as = await signedInRequest();
    const first = await as.get('/api/lists/groceries');
    expect(first.headers.get('cache-control')).toBe('private, no-cache');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    expect((await as.get('/api/lists/groceries', { headers: { 'if-none-match': etag! } })).status).toBe(304);

    await as.patch('/api/lists/groceries/items/groceries-3', { completed: true });
    expect((await as.get('/api/lists/groceries', { headers: { 'if-none-match': etag! } })).status).toBe(200);
  });

  it('GET /api/lists has an etag and answers 304 while nothing changes', async () => {
    const as = await signedInRequest();
    const etag = (await as.get('/api/lists')).headers.get('etag');
    expect(etag).toBeTruthy();
    expect((await as.get('/api/lists', { headers: { 'if-none-match': etag! } })).status).toBe(304);
  });
});

describe('the order of the lists (PUT /api/lists/order)', () => {
  beforeEach(async () => {
    await resetLists();
    await seedAppLists();
  });

  const ids = async (as: Awaited<ReturnType<typeof signedInRequest>>) =>
    (await as.json<ListsResponse>(await as.get('/api/lists'))).lists.map((l) => l.id);

  it('saves the new order, and GET /api/lists returns it sorted by position', async () => {
    const as = await signedInRequest();
    const reversed = ['packing', 'gifts', 'weekend', 'hardware', 'costco', 'groceries'];
    const res = await as.put('/api/lists/order', { ids: reversed });
    expect(res.status).toBe(204);
    expect(await ids(as)).toEqual(reversed);
    const rows = await db.select().from(schema.lists).all();
    expect(Object.fromEntries(rows.map((r) => [r.id, r.position]))).toMatchObject({ packing: 0, groceries: 5 });
  });

  it('a frame can reorder too', async () => {
    const frame = await frameSignedIn();
    expect((await frame.put('/api/lists/order', { ids: ['costco', 'groceries', 'hardware', 'weekend', 'gifts', 'packing'] })).status).toBe(204);
    expect((await ids(frame))[0]).toBe('costco');
  });

  it.each([
    ['a list missing', ['groceries', 'costco', 'hardware', 'weekend', 'gifts']],
    ['an unknown list', ['groceries', 'costco', 'hardware', 'weekend', 'gifts', 'packing', 'nope']],
    ['a list twice', ['groceries', 'groceries', 'hardware', 'weekend', 'gifts', 'packing']],
    ['no lists', []],
  ])('rejects %s with 400, and changes nothing', async (_, order) => {
    const as = await signedInRequest();
    const before = await ids(as);
    expect((await as.put('/api/lists/order', { ids: order })).status).toBe(400);
    expect(await ids(as)).toEqual(before);
  });

  it('an archived list is not one of the lists to order', async () => {
    const as = await signedInRequest();
    await as.del('/api/lists/packing');
    const order = ['gifts', 'weekend', 'hardware', 'costco', 'groceries'];
    expect((await as.put('/api/lists/order', { ids: order })).status).toBe(204);
    expect(await ids(as)).toEqual(order);
    expect((await as.put('/api/lists/order', { ids: [...order, 'packing'] })).status).toBe(400);
  });
});

describe('the order of the items (POST /api/lists/:id/items/:itemId/move)', () => {
  beforeEach(async () => {
    await resetLists();
    await seedAppLists();
  });

  const order = async (as: Awaited<ReturnType<typeof signedInRequest>>, list = 'weekend') =>
    (await as.json<ListResponse>(await as.get(`/api/lists/${list}`))).items.map((i) => i.id);

  it('moves an open item after another, to the top, and to the end', async () => {
    const as = await signedInRequest();
    const start = await order(as);
    const open = (await as.json<ListResponse>(await as.get('/api/lists/weekend'))).items.filter((i) => !i.completed).map((i) => i.id);
    expect((await as.post(`/api/lists/weekend/items/${open[0]}/move`, { after: open[2] })).status).toBe(204);
    expect((await order(as)).filter((id) => open.includes(id))).toEqual([open[1], open[2], open[0], open[3], open[4]]);
    expect((await as.post(`/api/lists/weekend/items/${open[4]}/move`, { after: null })).status).toBe(204);
    expect((await order(as)).slice(0, 2)).toEqual([open[4], open[1]]);
    expect((await as.post(`/api/lists/weekend/items/${open[4]}/move`, { after: open[3] })).status).toBe(204);
    expect((await order(as)).filter((id) => open.includes(id)).at(-1)).toBe(open[4]);
    // the ticked item is still last
    expect((await order(as)).at(-1)).toBe(start.at(-1));
  });

  it('survives many moves between the same two neighbours (renumbers when positions run out)', async () => {
    const as = await signedInRequest();
    const open = (await as.json<ListResponse>(await as.get('/api/lists/weekend'))).items.filter((i) => !i.completed).map((i) => i.id);
    for (let n = 0; n < 60; n++) {
      // alternate the last two items between the first two
      const moving = open[n % 2 ? 3 : 4]!;
      expect((await as.post(`/api/lists/weekend/items/${moving}/move`, { after: open[0] })).status).toBe(204);
    }
    const now = (await order(as)).filter((id) => open.includes(id));
    expect(now[0]).toBe(open[0]);
    expect(new Set(now).size).toBe(5);
  });

  it('a frame can move items too', async () => {
    const frame = await frameSignedIn();
    const items = (await frame.json<ListResponse>(await frame.get('/api/lists/weekend'))).items;
    expect((await frame.post(`/api/lists/weekend/items/${items[1]!.id}/move`, { after: null })).status).toBe(204);
  });

  it('rejects a target in another section, another list, or the item itself; 404 for unknown ones', async () => {
    const as = await signedInRequest();
    const items = (await as.json<ListResponse>(await as.get('/api/lists/weekend'))).items;
    const ticked = items.find((i) => i.completed)!;
    const [a, b] = items.filter((i) => !i.completed);
    const other = (await as.json<ListResponse>(await as.get('/api/lists/gifts'))).items[0]!;
    const before = await order(as);
    expect((await as.post(`/api/lists/weekend/items/${a!.id}/move`, { after: ticked.id })).status).toBe(400);
    expect((await as.post(`/api/lists/weekend/items/${a!.id}/move`, { after: other.id })).status).toBe(400);
    expect((await as.post(`/api/lists/weekend/items/${a!.id}/move`, { after: a!.id })).status).toBe(400);
    expect((await as.post(`/api/lists/weekend/items/${a!.id}/move`, {})).status).toBe(400);
    expect((await as.post(`/api/lists/weekend/items/nope/move`, { after: b!.id })).status).toBe(404);
    expect((await as.post(`/api/lists/nope/items/${a!.id}/move`, { after: null })).status).toBe(404);
    expect(await order(as)).toEqual(before);
  });
});

describe('to-do list fields: stars, due dates, sort, moving', () => {
  beforeEach(async () => {
    await resetLists();
    await seedAppLists();
  });

  it('PATCH stars and unstars an item, sets and clears due, edits notes', async () => {
    const as = await signedInRequest();
    const path = '/api/lists/weekend/items/weekend-3';
    expect(await as.json<TaskItem>(await as.patch(path, { starred: true, due: '2026-11-01', notes: 'Both sides' }))).toMatchObject({ starred: true, due: '2026-11-01', notes: 'Both sides' });
    const list = await as.json<ListResponse>(await as.get('/api/lists/weekend'));
    expect(list.items.find((i) => i.id === 'weekend-3')).toMatchObject({ starred: true, due: '2026-11-01' });
    expect(await as.json<TaskItem>(await as.patch(path, { starred: false, due: null }))).toMatchObject({ starred: false, due: null });
  });

  it.each(['11/01/2026', '2026-1-1', 'tomorrow', ''])('PATCH rejects the due date %j with 400', async (due) => {
    const as = await signedInRequest();
    expect((await as.patch('/api/lists/weekend/items/weekend-3', { due })).status).toBe(400);
  });

  it('POST items takes due and starred; they default to none', async () => {
    const as = await signedInRequest();
    const a = await as.json<TaskItem>(await as.post('/api/lists/weekend/items', { title: 'Mow', due: '2026-10-20', starred: true }));
    expect(a).toMatchObject({ due: '2026-10-20', starred: true });
    const b = await as.json<TaskItem>(await as.post('/api/lists/weekend/items', { title: 'Plain' }));
    expect(b).toMatchObject({ due: null, starred: false });
    expect((await as.post('/api/lists/weekend/items', { title: 'Bad', due: 'soon' })).status).toBe(400);
  });

  it('the seed carries the weekend list due dates and stars', async () => {
    const as = await signedInRequest();
    const body = await as.json<ListResponse>(await as.get('/api/lists/weekend'));
    expect(body.items.find((i) => i.id === 'weekend-2')).toMatchObject({ starred: true, due: '2026-10-10', notes: expect.stringContaining('Canadian Tire') });
  });

  it('GET /starred lists open starred items of live to-do lists, in list order; shopping, ticked, deleted and archived are out', async () => {
    const as = await signedInRequest();
    await as.patch('/api/lists/groceries/items/groceries-1', { starred: true }); // grocery list is shopping
    await as.patch('/api/lists/costco/items/costco-1', { starred: true }); // shopping
    await as.patch('/api/lists/packing/items/packing-1', { starred: true });
    await as.patch('/api/lists/weekend/items/weekend-6', { starred: true }); // ticked
    await as.patch('/api/lists/weekend/items/weekend-3', { starred: true });
    await as.patch('/api/lists/gifts/items/gifts-1', { starred: true });
    await as.del('/api/lists/gifts/items/gifts-1');
    const res = await as.json<{ items: TaskItem[] }>(await as.get('/api/lists/starred'));
    // seed stars: weekend-2 and gifts-3
    expect(res.items.map((i) => i.id)).toEqual(['weekend-2', 'weekend-3', 'gifts-3', 'packing-1']);
    const counted = await as.json<ListsResponse>(await as.get('/api/lists'));
    expect(counted.starred_count).toBe(4);
    await as.del('/api/lists/packing');
    expect((await as.json<ListsResponse>(await as.get('/api/lists'))).starred_count).toBe(3);
    expect((await as.json<{ items: TaskItem[] }>(await as.get('/api/lists/starred'))).items.map((i) => i.id)).toEqual(['weekend-2', 'weekend-3', 'gifts-3']);
  });

  it('PATCH list sets sort; new lists start manual; a bad sort is 400', async () => {
    const as = await signedInRequest();
    const made = await as.json<TaskListInfo>(await as.post('/api/lists', { title: 'New', kind: 'todo' }));
    expect(made.sort).toBe('manual');
    expect(await as.json<TaskListInfo>(await as.patch('/api/lists/weekend', { sort: 'due' }))).toMatchObject({ sort: 'due' });
    expect((await as.json<ListResponse>(await as.get('/api/lists/weekend'))).list.sort).toBe('due');
    expect((await as.patch('/api/lists/weekend', { sort: 'name' })).status).toBe(400);
  });

  it('PATCH list_id moves an item: the old one is gone, the new one is first in the target with the same fields', async () => {
    const as = await signedInRequest();
    const moved = await as.json<TaskItem>(await as.patch('/api/lists/weekend/items/weekend-2', { list_id: 'gifts' }));
    expect(moved.id).not.toBe('weekend-2');
    expect(moved).toMatchObject({ list_id: 'gifts', title: 'Swap summer and winter tires', starred: true, due: '2026-10-10', completed: false });
    expect(moved.notes).toContain('Canadian Tire');
    const gifts = await as.json<ListResponse>(await as.get('/api/lists/gifts'));
    expect(gifts.items[0]!.id).toBe(moved.id);
    const weekend = await as.json<ListResponse>(await as.get('/api/lists/weekend'));
    expect(weekend.items.some((i) => i.title.startsWith('Swap'))).toBe(false);
    const old = await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'weekend-2')).get();
    expect(old!.deleted_at).not.toBeNull();
  });

  it('a move can carry other edits, and the same list is a plain edit', async () => {
    const as = await signedInRequest();
    const moved = await as.json<TaskItem>(await as.patch('/api/lists/weekend/items/weekend-3', { list_id: 'packing', title: 'Clean gutters', starred: true }));
    expect(moved).toMatchObject({ list_id: 'packing', title: 'Clean gutters', starred: true });
    const same = await as.json<TaskItem>(await as.patch('/api/lists/weekend/items/weekend-1', { list_id: 'weekend', title: 'Rake' }));
    expect(same).toMatchObject({ id: 'weekend-1', list_id: 'weekend', title: 'Rake' });
  });

  it('a move to an unknown or archived list is 404 and leaves the item', async () => {
    const as = await signedInRequest();
    expect((await as.patch('/api/lists/weekend/items/weekend-3', { list_id: 'nope' })).status).toBe(404);
    await as.del('/api/lists/packing');
    expect((await as.patch('/api/lists/weekend/items/weekend-3', { list_id: 'packing' })).status).toBe(404);
    expect((await as.json<ListResponse>(await as.get('/api/lists/weekend'))).items.some((i) => i.id === 'weekend-3')).toBe(true);
  });
});

describe('dated to-dos (GET /api/lists/due)', () => {
  beforeEach(async () => {
    await resetLists();
    await seedAppLists();
  });

  it('lists dated items of to-do lists in the range, with their list, ordered by due date', async () => {
    const as = await signedInRequest();
    const res = await as.json<DueTasksResponse>(await as.get('/api/lists/due?from=2026-10-10&to=2026-10-31'));
    const dues = res.items.map((i) => i.due!);
    expect(dues.length).toBeGreaterThan(2);
    expect(dues).toEqual([...dues].sort());
    expect(res.items[0]).toMatchObject({ list_title: 'Weekend to-dos', list_emoji: '🏡', list_color: '#3D74F2' });
    // inclusive bounds
    const one = await as.json<DueTasksResponse>(await as.get('/api/lists/due?from=2026-10-10&to=2026-10-10'));
    expect(one.items.every((i) => i.due === '2026-10-10')).toBe(true);
    expect(one.items.length).toBeGreaterThan(0);
  });

  it('leaves out the grocery list, shopping lists, deleted items and archived lists; keeps ticked ones', async () => {
    const as = await signedInRequest();
    await as.patch('/api/lists/groceries/items/groceries-1', { due: '2026-10-12' });
    await as.patch('/api/lists/costco/items/costco-1', { due: '2026-10-12' });
    const a = await as.json<TaskItem>(await as.post('/api/lists/weekend/items', { title: 'Ticked', due: '2026-10-12' }));
    await as.patch(`/api/lists/weekend/items/${a.id}`, { completed: true });
    const gone = await as.json<TaskItem>(await as.post('/api/lists/weekend/items', { title: 'Gone', due: '2026-10-12' }));
    await as.del(`/api/lists/weekend/items/${gone.id}`);
    const p = await as.json<TaskItem>(await as.post('/api/lists/packing/items', { title: 'Archived soon', due: '2026-10-12' }));
    const q = '/api/lists/due?from=2026-10-12&to=2026-10-12';
    let items = (await as.json<DueTasksResponse>(await as.get(q))).items;
    expect(items.map((i) => i.id)).toContain(a.id);
    expect(items.find((i) => i.id === a.id)!.completed).toBe(true);
    expect(items.map((i) => i.id)).toContain(p.id);
    expect(items.map((i) => i.id)).not.toContain(gone.id);
    expect(items.map((i) => i.list_id)).not.toContain('groceries');
    expect(items.map((i) => i.list_id)).not.toContain('costco');
    await as.del('/api/lists/packing');
    items = (await as.json<DueTasksResponse>(await as.get(q))).items;
    expect(items.map((i) => i.id)).not.toContain(p.id);
  });

  it('?overdue=1 adds open items due before the range, not ticked ones', async () => {
    const as = await signedInRequest();
    const q = '/api/lists/due?from=2026-10-12&to=2026-10-12';
    expect((await as.json<DueTasksResponse>(await as.get(q))).items.some((i) => i.due! < '2026-10-12')).toBe(false);
    const late = (await as.json<DueTasksResponse>(await as.get(`${q}&overdue=1`))).items;
    expect(late.find((i) => i.id === 'weekend-2')).toMatchObject({ due: '2026-10-10', completed: false });
    await as.patch('/api/lists/weekend/items/weekend-2', { completed: true });
    expect((await as.json<DueTasksResponse>(await as.get(`${q}&overdue=1`))).items.some((i) => i.id === 'weekend-2')).toBe(false);
  });

  it('validates the range', async () => {
    const as = await signedInRequest();
    for (const bad of ['', '?from=2026-10-12', '?from=x&to=y', '?from=2026-10-13&to=2026-10-12', '?from=2026-01-01&to=2026-12-31']) {
      expect((await as.get(`/api/lists/due${bad}`)).status).toBe(400);
    }
  });
});
