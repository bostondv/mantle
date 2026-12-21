import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { AisleId, HouseholdConfig, ListResponse, PatchItemResponse, TaskItem } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { loadHousehold } from '../src/household.ts';
import { AISLE_IDS } from '../src/lists/aisles.ts';
import type { SyncCtx } from '../src/lists/ctx.ts';
import { addItem, moveItem, pushMove, removeItem } from '../src/lists/items.ts';
import { pushItems, runListsPass } from '../src/lists/sync.ts';
import { bindList } from '../src/lists/syncs.ts';
import type { Clock } from '../src/providers/types.ts';
import { env, signedInRequest } from './helpers.ts';
import { resetLists } from './lists-seed.ts';
import { FakeTasks } from './tasks-fake.ts';

const db = getDb(env.DB);

/** An item row; position and created_at keep a total order. */
async function put(id: string, list: string, title: string, position: number, extra: Partial<typeof schema.listItems.$inferInsert> = {}) {
  await db.insert(schema.listItems).values({ id, list_id: list, title, notes: null, completed: false, position, created_by: null, created_at: position, updated_at: 0, deleted_at: null, ...extra });
}
async function putList(id: string, kind: 'todo' | 'shopping', extra: Partial<typeof schema.lists.$inferInsert> = {}) {
  await db.insert(schema.lists).values({ id, title: id, kind, color: null, emoji: null, position: 0, created_by: null, created_at: 0, archived_at: null, ...extra });
}
const row = (id: string) => db.select().from(schema.listItems).where(eq(schema.listItems.id, id)).get();
const ids = (items: TaskItem[]) => items.map((i) => i.id);

describe('subtasks on the lists API', () => {
  beforeEach(async () => {
    await resetLists();
    await putList('t', 'todo');
    await putList('u', 'todo');
    for (const [n, id] of ['a', 'b', 'c', 'd'].entries()) await put(id, 't', id.toUpperCase(), n);
    await put('x', 'u', 'X', 0);
  });

  const get = async (as: Awaited<ReturnType<typeof signedInRequest>>, list = 't') => (await as.json<ListResponse>(await as.get(`/api/lists/${list}`))).items;
  const patch = async (as: Awaited<ReturnType<typeof signedInRequest>>, id: string, body: object, list = 't') => as.patch(`/api/lists/${list}/items/${id}`, body);

  it('PATCH parent_id makes a subtask at the end of the parent, and the list shows the family with counts', async () => {
    const as = await signedInRequest();
    const first = await as.json<TaskItem>(await patch(as, 'b', { parent_id: 'a' }));
    expect(first.parent_id).toBe('a');
    expect((await patch(as, 'c', { parent_id: 'a' })).status).toBe(200);
    const items = await get(as);
    expect(ids(items)).toEqual(['a', 'b', 'c', 'd']);
    expect(items[0]).toMatchObject({ id: 'a', subtask_total: 2, subtask_done: 0 });
    expect(items[1]).toMatchObject({ id: 'b', parent_id: 'a' });
    expect(items[3]!.parent_id).toBeUndefined();
    // appended: c after b
    expect((await row('c'))!.position).toBeGreaterThan((await row('b'))!.position);
    // the parent in PATCH responses carries its counts
    const parent = await as.json<TaskItem>(await patch(as, 'a', { starred: true }));
    expect(parent).toMatchObject({ subtask_total: 2, subtask_done: 0 });
  });

  it.each([
    ['itself', 'a', { parent_id: 'a' }, 'own parent'],
    ['an item that is not on the list', 'a', { parent_id: 'nope' }, 'another item of this list'],
    ['an item of another list', 'a', { parent_id: 'x' }, 'another item of this list'],
  ])('rejects a parent that is %s', async (_, id, body, message) => {
    const as = await signedInRequest();
    const res = await patch(as, id, body);
    expect(res.status).toBe(400);
    expect(await as.json<{ error: string; message: string }>(res)).toMatchObject({ error: 'invalid_request', message: expect.stringContaining(message) });
    expect((await row(id))!.parent_id).toBeNull();
  });

  it('rejects a deeper level and a task with subtasks becoming a subtask', async () => {
    const as = await signedInRequest();
    await patch(as, 'b', { parent_id: 'a' });
    const deep = await patch(as, 'd', { parent_id: 'b' });
    expect(deep.status).toBe(400);
    expect((await as.json<{ message: string }>(deep)).message).toContain('one level');
    const heavy = await patch(as, 'a', { parent_id: 'd' });
    expect(heavy.status).toBe(400);
    expect((await as.json<{ message: string }>(heavy)).message).toContain('has subtasks');
    // the same rules on the move route and on add
    expect((await as.post('/api/lists/t/items/d/move', { parent_id: 'b' })).status).toBe(400);
    expect((await as.post('/api/lists/t/items/a/move', { parent_id: 'd' })).status).toBe(400);
    expect((await as.post('/api/lists/t/items', { title: 'deep', parent_id: 'b' })).status).toBe(400);
    expect((await as.post('/api/lists/t/items', { title: 'lost', parent_id: 'x' })).status).toBe(400);
    expect((await as.post('/api/lists/t/items', { title: 'empty', parent_id: '' })).status).toBe(400);
    expect((await as.post('/api/lists/t/items/d/move', {})).status).toBe(400);
    expect((await as.post('/api/lists/t/items/d/move', { parent_id: 'a', after: 'c' })).status).toBe(400); // c is not a subtask of a
  });

  it('a parent cannot come along into another list as a subtask: list_id with a parent is rejected', async () => {
    const as = await signedInRequest();
    expect((await patch(as, 'd', { parent_id: 'a', list_id: 'u' })).status).toBe(400);
  });

  it('POST adds a subtask at the end of its parent', async () => {
    const as = await signedInRequest();
    await patch(as, 'b', { parent_id: 'a' });
    const made = await as.json<TaskItem>(await as.post('/api/lists/t/items', { title: 'New', parent_id: 'a' }));
    expect(made.parent_id).toBe('a');
    const items = await get(as);
    expect(ids(items).slice(0, 3)).toEqual(['a', 'b', made.id]);
  });

  it('move takes the depth with the drop: under a parent after a sibling, first, and via the parent itself', async () => {
    const as = await signedInRequest();
    await patch(as, 'b', { parent_id: 'a' });
    await patch(as, 'c', { parent_id: 'a' });
    expect((await as.post('/api/lists/t/items/d/move', { after: 'b', parent_id: 'a' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'b', 'd', 'c']);
    expect((await as.post('/api/lists/t/items/d/move', { after: null, parent_id: 'a' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'd', 'b', 'c']);
    // after the parent itself = first subtask
    expect((await as.post('/api/lists/t/items/c/move', { after: 'a', parent_id: 'a' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'c', 'd', 'b']);
    // parent_id alone appends; the order is stable through repeated drops
    expect((await as.post('/api/lists/t/items/c/move', { parent_id: 'a' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'd', 'b', 'c']);
  });

  it('a drop between very close positions renumbers the level', async () => {
    const as = await signedInRequest();
    await db.update(schema.listItems).set({ position: 1.0000001 }).where(eq(schema.listItems.id, 'b'));
    await db.update(schema.listItems).set({ position: 1.0000002 }).where(eq(schema.listItems.id, 'c'));
    expect((await as.post('/api/lists/t/items/d/move', { after: 'b' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'b', 'd', 'c']);
  });

  it('outdent (PATCH null) lands right after the old parent and its subtasks; move to top level can name the place', async () => {
    const as = await signedInRequest();
    for (const id of ['b', 'c']) await patch(as, id, { parent_id: 'a' });
    const out = await as.json<TaskItem>(await patch(as, 'b', { parent_id: null }));
    expect(out.parent_id).toBeUndefined();
    // a, then its remaining subtask c, then the outdented b, then d
    expect(ids(await get(as))).toEqual(['a', 'c', 'b', 'd']);
    // dropping at top level after a subtask means after that subtask's family
    await patch(as, 'b', { parent_id: 'a' });
    expect((await as.post('/api/lists/t/items/b/move', { parent_id: null, after: 'c' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'c', 'b', 'd']);
    expect((await row('b'))!.parent_id).toBeNull();
    // moving a parent among top-level items carries its subtasks
    expect((await as.post('/api/lists/t/items/a/move', { after: 'd' })).status).toBe(204);
    expect(ids(await get(as))).toEqual(['b', 'd', 'a', 'c']);
  });

  it('ticking a parent ticks its open subtasks and returns their ids; unticking it only unticks the parent', async () => {
    const as = await signedInRequest();
    for (const id of ['b', 'c']) await patch(as, id, { parent_id: 'a' });
    await patch(as, 'c', { completed: true });
    const done = await as.json<PatchItemResponse>(await patch(as, 'a', { completed: true }));
    expect(done).toMatchObject({ completed: true, completed_subtask_ids: ['b'], subtask_total: 2, subtask_done: 2 });
    expect((await row('b'))!.completed).toBe(true);
    const undone = await as.json<PatchItemResponse>(await patch(as, 'a', { completed: false }));
    expect(undone.completed).toBe(false);
    expect(undone.completed_subtask_ids).toBeUndefined();
    expect((await row('b'))!.completed).toBe(true);
    // undo of the toast: the client unticks the ids it was given
    await patch(as, 'b', { completed: false });
    expect((await row('b'))!.completed).toBe(false);
    // ticking a subtask does not tick the parent
    await patch(as, 'b', { completed: true });
    expect((await row('a'))!.completed).toBe(false);
  });

  it('a family is open while the parent or any subtask is unticked', async () => {
    const as = await signedInRequest();
    for (const id of ['b', 'c']) await patch(as, id, { parent_id: 'a' });
    await patch(as, 'a', { completed: true }); // ticks b and c
    await patch(as, 'c', { completed: false });
    await patch(as, 'd', { completed: true });
    // a is ticked but c is open: the family stays with the open ones; its done subtask sinks under it; d (ticked) is last
    expect(ids(await get(as))).toEqual(['a', 'c', 'b', 'd']);
    const list = await as.json<ListResponse>(await as.get('/api/lists/t'));
    expect(list.list.open_count).toBe(1);
  });

  it('deleting a parent deletes its subtasks (tombstones); deleting a subtask leaves the parent', async () => {
    const as = await signedInRequest();
    for (const id of ['b', 'c']) await patch(as, id, { parent_id: 'a' });
    expect((await as.del('/api/lists/t/items/b')).status).toBe(204);
    expect(ids(await get(as))).toEqual(['a', 'c', 'd']);
    expect((await as.del('/api/lists/t/items/a')).status).toBe(204);
    expect(ids(await get(as))).toEqual(['d']);
    for (const id of ['a', 'b', 'c']) expect((await row(id))!.deleted_at).not.toBeNull();
  });

  it('clearing ticked items keeps a ticked parent that still has an open subtask', async () => {
    const as = await signedInRequest();
    for (const id of ['b', 'c']) await patch(as, id, { parent_id: 'a' });
    await patch(as, 'a', { completed: true });
    await patch(as, 'c', { completed: false });
    await patch(as, 'd', { completed: true });
    const res = await as.post('/api/lists/t/clear', {});
    expect((await as.json<{ removed: number }>(res)).removed).toBe(2); // b and d
    expect(ids(await get(as))).toEqual(['a', 'c']);
    await patch(as, 'c', { completed: true });
    expect((await as.json<{ removed: number }>(await as.post('/api/lists/t/clear', {}))).removed).toBe(2); // a and c
  });

  it('moving a parent to another list takes its subtasks along; a subtask goes alone, as a top-level item', async () => {
    const as = await signedInRequest();
    for (const id of ['b', 'c']) await patch(as, id, { parent_id: 'a' });
    await patch(as, 'c', { completed: true });
    const moved = await as.json<TaskItem>(await patch(as, 'a', { list_id: 'u' }));
    expect(moved.list_id).toBe('u');
    expect(moved.id).not.toBe('a');
    expect(moved).toMatchObject({ subtask_total: 2, subtask_done: 1 });
    expect(ids(await get(as))).toEqual(['d']);
    const there = await get(as, 'u');
    expect(there.map((i) => i.title)).toEqual(['A', 'B', 'C', 'X']);
    expect(there.filter((i) => i.parent_id === moved.id).map((i) => i.title)).toEqual(['B', 'C']);
    expect(there.find((i) => i.title === 'C')!.completed).toBe(true);
    for (const id of ['a', 'b', 'c']) expect((await row(id))!.deleted_at).not.toBeNull();

    // a subtask on its own
    const e = await as.json<TaskItem>(await as.post('/api/lists/t/items', { title: 'E' }));
    const f = await as.json<TaskItem>(await as.post('/api/lists/t/items', { title: 'F', parent_id: e.id }));
    const alone = await as.json<TaskItem>(await patch(as, f.id, { list_id: 'u' }));
    expect(alone.parent_id).toBeUndefined();
    expect(ids(await get(as))).toContain(e.id);
    expect((await get(as, 'u')).find((i) => i.id === alone.id)!.parent_id).toBeUndefined();
  });

  it('due order: a parent sorts by its own date, else by the earliest date among its subtasks', async () => {
    const as = await signedInRequest();
    await as.patch('/api/lists/t', { sort: 'due' });
    await db.update(schema.listItems).set({ due: '2026-10-20' }).where(eq(schema.listItems.id, 'a'));
    await db.update(schema.listItems).set({ due: '2026-10-15' }).where(eq(schema.listItems.id, 'd'));
    // c (due 2026-10-10) is a subtask of b (no date): b sorts first through it; its own date wins for a over a subtask date
    await db.update(schema.listItems).set({ due: '2026-10-10', parent_id: 'b', position: 5 }).where(eq(schema.listItems.id, 'c'));
    await db.update(schema.listItems).set({ due: '2026-10-01', parent_id: 'a', position: 5 }).where(eq(schema.listItems.id, 'x'));
    await db.update(schema.listItems).set({ list_id: 't' }).where(eq(schema.listItems.id, 'x'));
    // order: b (via c, 10-10), d (10-15), a (own 10-20, though subtask x is 10-01), family rows follow their parent
    expect(ids(await get(as))).toEqual(['b', 'c', 'd', 'a', 'x']);
  });
});

describe('subtasks on a shopping list, by aisle', () => {
  beforeEach(async () => {
    await resetLists();
    await db.delete(schema.aisleNames);
    await putList('shop', 'shopping', { sort: 'aisle' });
  });

  it('a parent with a real aisle keeps its family together in that aisle', async () => {
    const as = await signedInRequest();
    await put('m', 'shop', 'Milk', 0);
    await put('m1', 'shop', 'Spinach', 0, { parent_id: 'm' });
    await put('m2', 'shop', 'Balloons', 1, { parent_id: 'm' });
    await put('b', 'shop', 'Bananas', 1);
    const items = (await as.json<ListResponse>(await as.get('/api/lists/shop'))).items;
    const dairy = AISLE_IDS.indexOf('dairy');
    const produce = AISLE_IDS.indexOf('produce');
    expect(ids(items)).toEqual(dairy < produce ? ['m', 'm1', 'm2', 'b'] : ['b', 'm', 'm1', 'm2']);
    const milk = items.find((i) => i.id === 'm')!;
    expect(milk).toMatchObject({ aisle: 'dairy', subtask_total: 2, subtask_done: 0 });
    // the subtasks keep their own aisle field but stay under the parent, with no parent label
    expect(items.find((i) => i.id === 'm1')).toMatchObject({ parent_id: 'm' });
    expect(items.find((i) => i.id === 'm1')!.parent_title).toBeUndefined();
  });

  it('a parent that lands in Other is flattened: subtasks are filed by their own names and carry the parent name', async () => {
    const as = await signedInRequest();
    await put('p', 'shop', 'Zzyzx party', 0);
    await put('p1', 'shop', 'Spinach', 0, { parent_id: 'p' });
    await put('p2', 'shop', 'Birthday candle', 1, { parent_id: 'p' });
    await put('p3', 'shop', 'Zzyzx widget', 2, { parent_id: 'p', completed: true });
    const items = (await as.json<ListResponse>(await as.get('/api/lists/shop'))).items;
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get('p')).toMatchObject({ aisle: 'other', subtask_total: 3, subtask_done: 1 });
    expect(byId.get('p1')).toMatchObject({ aisle: 'produce', parent_id: 'p', parent_title: 'Zzyzx party' });
    expect(byId.get('p2')).toMatchObject({ aisle: 'household', parent_title: 'Zzyzx party' });
    const order = ids(items);
    expect(order.indexOf('p1')).toBeLessThan(order.indexOf('p2')); // produce before household in the default aisle order
    expect(order.indexOf('p2')).toBeLessThan(order.indexOf('p')); // and both before Other
    // a ticked flattened subtask is ticked on its own: it goes after the open rows
    expect(order.at(-1)).toBe('p3');
  });

  it('follows the list\'s own aisle order', async () => {
    const as = await signedInRequest();
    const order: AisleId[] = [...AISLE_IDS.filter((a) => a !== 'other')].reverse();
    order.push('other');
    expect((await as.patch('/api/lists/shop', { aisle_order: order })).status).toBe(200);
    await put('m', 'shop', 'Milk', 0);
    await put('b', 'shop', 'Bananas', 1);
    const items = (await as.json<ListResponse>(await as.get('/api/lists/shop'))).items;
    expect(ids(items)).toEqual(order.indexOf('dairy') < order.indexOf('produce') ? ['m', 'b'] : ['b', 'm']);
  });
});

// ---- the Google Tasks side ---------------------------------------------------------------------------------------

describe('subtasks and the Google Tasks sync', () => {
  const T0 = 10_000;
  let now = T0;
  const clock: Clock = { now: () => now, timezone: 'America/Toronto', fixed: true };
  let h: HouseholdConfig;
  let fakes = new Map<string, FakeTasks>();
  const fakeFor = (member: string): FakeTasks => {
    let f = fakes.get(member);
    if (!f) fakes.set(member, (f = new FakeTasks(() => now)));
    return f;
  };
  const ctx = (): SyncCtx => ({ env, db, household: h, clock, tasks: fakeFor });
  const gl = 'gl-morgan';
  const live = () => fakeFor('morgan').live(gl);
  const task = (title: string) => live().find((t) => t.title === title)!;
  const item = (id: string) => db.select().from(schema.listItems).where(eq(schema.listItems.id, id)).get();

  async function bind() {
    const f = fakeFor('morgan');
    if (!f.lists_.has(gl)) f.addList(gl, 'Party');
    const list = await db.select().from(schema.lists).where(eq(schema.lists.id, 'party')).get();
    const out = await bindList(ctx(), list!, 'morgan', { google_list_id: gl });
    if (out === 'not_found' || out === 'in_use') throw new Error(out);
    return out.sync;
  }

  beforeEach(async () => {
    await resetLists();
    await putList('party', 'todo');
    await put('p', 'party', 'Plan', 0);
    await put('s1', 'party', 'Book venue', 0, { parent_id: 'p' });
    await put('s2', 'party', 'Send invites', 1, { parent_id: 'p' });
    await put('o', 'party', 'Other', 1);
    await db.update(schema.householdSettings).set({ grocery_list: null }).where(eq(schema.householdSettings.id, 1));
    h = (await loadHousehold(db))!;
    fakes = new Map();
    now = T0;
  });

  it('binding creates the parent before its subtasks and gives each subtask its parent and sibling order', async () => {
    await bind();
    const f = fakeFor('morgan');
    expect(f.count('createTask')).toBe(4);
    expect(task('Book venue').parent).toBe(task('Plan').id);
    expect(task('Send invites').parent).toBe(task('Plan').id);
    expect(task('Plan').parent).toBeNull();
    const subs = live().filter((t) => t.parent).sort((a, b) => a.position - b.position).map((t) => t.title);
    expect(subs).toEqual(['Book venue', 'Send invites']);
    // later passes change nothing: no echo
    now = T0 + 5;
    await runListsPass(ctx());
    expect(f.count('createTask')).toBe(4);
    expect(f.count('updateTask')).toBe(0);
    expect(f.count('moveTask')).toBe(0);
    expect((await item('s1'))!.parent_id).toBe('p');
  });

  it('pushItems writes a parent before a subtask even when the subtask is named first', async () => {
    await resetLists();
    await putList('party', 'todo');
    await put('p', 'party', 'Plan', 0);
    await put('s1', 'party', 'Book venue', 0, { parent_id: 'p' });
    await bind();
    const f = fakeFor('morgan');
    f.tasks.clear();
    await db.delete(schema.itemLinks);
    now = T0 + 1;
    await pushItems(ctx(), 'party', ['s1', 'p']);
    expect(task('Book venue').parent).toBe(task('Plan').id);
    expect(f.count('createTask')).toBe(4); // 2 from the bind, 2 again
  });

  it('a subtask waits (pending) while its parent has no task yet, then follows it', async () => {
    await bind();
    const f = fakeFor('morgan');
    f.failNext('createTask', new Error('boom'));
    now = T0 + 10;
    const parent = await addItem(ctx(), 'party', 'Shopping', undefined, 'morgan');
    const sub = await addItem(ctx(), 'party', 'Cake', undefined, 'morgan', { parent_id: parent.id });
    expect(live().map((t) => t.title)).not.toContain('Shopping');
    expect(live().map((t) => t.title)).not.toContain('Cake'); // not made at the top level meanwhile
    now = T0 + 20;
    await runListsPass(ctx());
    expect(task('Cake').parent).toBe(task('Shopping').id);
    expect((await item(sub.id))!.parent_id).toBe(parent.id);
  });

  it('an app move under a parent, and out again, is mirrored with tasks.move (parent and previous together)', async () => {
    await bind();
    const f = fakeFor('morgan');
    now = T0 + 10;
    const into = await moveItem(ctx(), 'party', 'o', 's1', 'p');
    if (into === 'bad_target') throw new Error(into);
    await pushMove(ctx(), 'party', 'o', into.previous, into.parent);
    expect(task('Other').parent).toBe(task('Plan').id);
    expect(live().filter((t) => t.parent).sort((a, b) => a.position - b.position).map((t) => t.title)).toEqual(['Book venue', 'Other', 'Send invites']);
    expect(f.count('moveTask')).toBe(1);

    const out = await moveItem(ctx(), 'party', 'o', undefined, null);
    if (out === 'bad_target') throw new Error(out);
    await pushMove(ctx(), 'party', 'o', out.previous, out.parent);
    expect(task('Other').parent).toBeNull();
    // the next pass sees only our own echo
    now = T0 + 30;
    await runListsPass(ctx());
    expect((await item('o'))!.parent_id).toBeNull();
    expect(f.count('moveTask')).toBe(2);
  });

  it('pull maps Google parents to parent_id; a task two levels deep, or under an unknown parent, becomes top level', async () => {
    const f = fakeFor('morgan');
    f.addList(gl, 'Party');
    const top = f.createAt(gl, 'Trip', 100);
    const sub = f.createAt(gl, 'Pack', 101, { parent: top.id });
    const deep = f.createAt(gl, 'Socks', 102, { parent: sub.id });
    const orphan = f.createAt(gl, 'Lost', 103, { parent: 'g-gone' });
    now = T0 + 50;
    await db.delete(schema.listItems);
    await bind();
    now = T0 + 100;
    await runListsPass(ctx());
    const byTitle = async (title: string) => db.select().from(schema.listItems).where(and(eq(schema.listItems.list_id, 'party'), eq(schema.listItems.title, title))).get();
    const trip = (await byTitle('Trip'))!;
    expect((await byTitle('Pack'))!.parent_id).toBe(trip.id);
    expect((await byTitle('Socks'))!.parent_id).toBeNull();
    expect((await byTitle('Lost'))!.parent_id).toBeNull();
    expect(trip.parent_id).toBeNull();
    void deep; void orphan;
    // and the app does not rewrite Google: the tree there is as the user left it
    expect(f.tasks.get(deep.id)!.parent).toBe(sub.id);
    expect(f.count('createTask')).toBe(0);
  });

  it('a subtask made in Google arrives under its parent even when it is listed first, and a later Google reparent is followed', async () => {
    await bind();
    const f = fakeFor('morgan');
    const sub = f.createAt(gl, 'Order cake', T0 + 200, { parent: task('Other').id });
    now = T0 + 300;
    await runListsPass(ctx());
    const made = (await db.select().from(schema.listItems).where(eq(schema.listItems.title, 'Order cake')).get())!;
    expect(made.parent_id).toBe('o');
    // moved to another parent in Google later
    f.reparentAt(sub.id, task('Plan').id, T0 + 400);
    now = T0 + 500;
    await runListsPass(ctx());
    expect((await item(made.id))!.parent_id).toBe('p');
    // and out to the top level
    f.reparentAt(sub.id, null, T0 + 600);
    now = T0 + 700;
    await runListsPass(ctx());
    expect((await item(made.id))!.parent_id).toBeNull();
  });

  it('deleting a parent in the app removes its subtasks from Google too', async () => {
    await bind();
    now = T0 + 10;
    expect(await removeItem(ctx(), 'party', (await item('p'))!)).toEqual(['s1', 's2', 'p']);
    expect(live().map((t) => t.title)).toEqual(['Other']);
    expect(await db.select().from(schema.itemLinks).where(eq(schema.itemLinks.item_id, 's1')).all()).toHaveLength(0);
  });
});
