import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { BulkAddItemsResponse, HouseholdConfig, ListResponse, TaskItem } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { loadHousehold } from '../src/household.ts';
import type { SyncCtx } from '../src/lists/ctx.ts';
import { pushItems } from '../src/lists/sync.ts';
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
const ids = (items: TaskItem[]) => items.map((i) => i.id);
const titles = (items: TaskItem[]) => items.map((i) => i.title);
const rowCount = async (list: string) => (await db.select().from(schema.listItems).where(eq(schema.listItems.list_id, list)).all()).length;

describe('lists: after_id and bulk add', () => {
  beforeEach(async () => {
    await resetLists();
    await putList('t', 'todo');
    await putList('u', 'todo');
    for (const [n, id] of ['a', 'b', 'c', 'd'].entries()) await put(id, 't', id.toUpperCase(), n);
    await put('x', 'u', 'X', 0);
  });

  const get = async (as: Awaited<ReturnType<typeof signedInRequest>>, list = 't') => (await as.json<ListResponse>(await as.get(`/api/lists/${list}`))).items;
  const err = async (res: Response) => ({ status: res.status, body: (await res.json()) as { error: string; message?: string } });

  describe('POST /api/lists/:id/items with after_id', () => {
    it('places the new top-level item right after the given open item', async () => {
      const as = await signedInRequest();
      const res = await as.post('/api/lists/t/items', { title: 'N', after_id: 'b' });
      expect(res.status).toBe(201);
      const item = await as.json<TaskItem>(res);
      expect(item).toMatchObject({ title: 'N', list_id: 't', completed: false });
      expect(item.parent_id ?? null).toBeNull();
      expect(titles(await get(as))).toEqual(['A', 'B', 'N', 'C', 'D']);
    });

    it('rejects an after_id that is an item of another list', async () => {
      const as = await signedInRequest();
      const res = await as.post('/api/lists/t/items', { title: 'N', after_id: 'x' });
      expect(await err(res)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
      expect(await rowCount('t')).toBe(4);
    });

    it('rejects an unknown after_id and after_id together with parent_id', async () => {
      const as = await signedInRequest();
      expect((await err(await as.post('/api/lists/t/items', { title: 'N', after_id: 'nope' }))).status).toBe(400);
      expect((await err(await as.post('/api/lists/t/items', { title: 'N', after_id: 'b', parent_id: 'a' }))).status).toBe(400);
      expect(await rowCount('t')).toBe(4);
    });

    it('without after_id, the item still goes first', async () => {
      const as = await signedInRequest();
      expect((await as.post('/api/lists/t/items', { title: 'N' })).status).toBe(201);
      expect(titles(await get(as))[0]).toBe('N');
    });
  });

  describe('POST /api/lists/:id/items/bulk', () => {
    it('adds a block after after_id, in the order given', async () => {
      const as = await signedInRequest();
      const res = await as.post('/api/lists/t/items/bulk', { titles: ['P', 'Q', 'R'], after_id: 'b' });
      expect(res.status).toBe(201);
      const body = await as.json<BulkAddItemsResponse>(res);
      expect(titles(body.items)).toEqual(['P', 'Q', 'R']);
      expect(body.items.every((i) => i.list_id === 't' && (i.parent_id ?? null) === null && !i.completed)).toBe(true);
      expect(titles(await get(as))).toEqual(['A', 'B', 'P', 'Q', 'R', 'C', 'D']);
    });

    it('adds a block at the top of the list, in order, when after_id is omitted', async () => {
      const as = await signedInRequest();
      const res = await as.post('/api/lists/t/items/bulk', { titles: ['P', 'Q'] });
      expect(res.status).toBe(201);
      expect(titles((await as.json<BulkAddItemsResponse>(res)).items)).toEqual(['P', 'Q']);
      expect(titles(await get(as))).toEqual(['P', 'Q', 'A', 'B', 'C', 'D']);
    });

    it('keeps the order when the gap after the anchor has no room', async () => {
      // positions 0..3 with no gap: a block of 2 after 'a' must renumber rather than collide
      await db.update(schema.listItems).set({ position: 0 }).where(eq(schema.listItems.id, 'a'));
      await db.update(schema.listItems).set({ position: 0.000001 }).where(eq(schema.listItems.id, 'b'));
      const as = await signedInRequest();
      expect((await as.post('/api/lists/t/items/bulk', { titles: ['P', 'Q'], after_id: 'a' })).status).toBe(201);
      expect(titles(await get(as))).toEqual(['A', 'P', 'Q', 'B', 'C', 'D']);
    });

    it('after a subtask, the block goes after the whole family', async () => {
      await db.update(schema.listItems).set({ parent_id: 'a', position: 0.5 }).where(eq(schema.listItems.id, 'b'));
      const as = await signedInRequest();
      expect((await as.post('/api/lists/t/items/bulk', { titles: ['P'], after_id: 'b' })).status).toBe(201);
      expect(titles(await get(as))).toEqual(['A', 'B', 'P', 'C', 'D']);
    });

    it.each([
      ['no titles', { titles: [] }],
      ['more than 100 titles', { titles: Array.from({ length: 101 }, (_, i) => `t${i}`) }],
      ['a blank title', { titles: ['P', '   '] }],
      ['a title over 200 characters', { titles: ['x'.repeat(201)] }],
      ['an unknown after_id', { titles: ['P'], after_id: 'nope' }],
      ['an after_id from another list', { titles: ['P'], after_id: 'x' }],
      ['an after_id that is ticked', { titles: ['P'], after_id: 'done' }],
    ])('rejects %s with 400 and inserts nothing', async (_, body) => {
      await put('done', 't', 'Done', 9, { completed: true });
      const before = await rowCount('t');
      const as = await signedInRequest();
      const res = await err(await as.post('/api/lists/t/items/bulk', body));
      expect(res.status).toBe(400);
      expect(await rowCount('t')).toBe(before);
    });

    it('answers 404 for an unknown list and inserts nothing', async () => {
      const as = await signedInRequest();
      const res = await err(await as.post('/api/lists/nope/items/bulk', { titles: ['P'] }));
      expect(res.status).toBe(404);
      expect(await rowCount('t')).toBe(4);
    });
  });
});

describe('after_id and bulk add on the Google Tasks side', () => {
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
  const googleTitles = () => fakeFor('morgan').live(gl).map((t) => t.title);

  beforeEach(async () => {
    await resetLists();
    await putList('t', 'todo');
    for (const [n, id] of ['a', 'b', 'c', 'd'].entries()) await put(id, 't', id.toUpperCase(), n);
    await db.update(schema.householdSettings).set({ grocery_list: null }).where(eq(schema.householdSettings.id, 1));
    h = (await loadHousehold(db))!;
    fakes = new Map();
    now = T0;
  });

  it('new top-level items inserted mid-list are created in Google after their list neighbours', async () => {
    const f = fakeFor('morgan');
    f.addList(gl, 'T');
    const list = await db.select().from(schema.lists).where(eq(schema.lists.id, 't')).get();
    const out = await bindList(ctx(), list!, 'morgan', { google_list_id: gl });
    if (out === 'not_found' || out === 'in_use') throw new Error(out);
    expect(googleTitles()).toEqual(['A', 'B', 'C', 'D']);

    // X and Y go between B and C in the list
    await put('x', 't', 'X', 1.5);
    await put('y', 't', 'Y', 1.75);
    const createsBefore = f.count('createTask');
    await pushItems(ctx(), 't', ['x', 'y']);
    expect(googleTitles()).toEqual(['A', 'B', 'X', 'Y', 'C', 'D']);
    // one Google call per title, and no move chains
    expect(f.count('createTask') - createsBefore).toBe(2);
    expect(f.count('moveTask')).toBe(0);
  });
});
