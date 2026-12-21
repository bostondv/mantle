import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { HouseholdConfig } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { loadHousehold } from '../src/household.ts';
import type { SyncCtx } from '../src/lists/ctx.ts';
import { MIGRATED_KEY, migrateLists } from '../src/lists/migrate.ts';
import { runListsPass } from '../src/lists/sync.ts';
import type { Clock } from '../src/providers/types.ts';
import { env } from './helpers.ts';
import { resetLists } from './lists-seed.ts';
import { FakeTasks } from './tasks-fake.ts';

// The one-time import of the primary's Google Tasks lists (docs/design/per-user-sync.md, Migration).
const db = getDb(env.DB);
const T0 = 10_000;
let now = T0;
const clock: Clock = { now: () => now, timezone: 'America/Toronto', fixed: true };
let fake: FakeTasks;
const ctx = (household: HouseholdConfig): SyncCtx => ({ env, db, household, clock, tasks: () => fake });

beforeEach(async () => {
  await resetLists();
  now = T0;
  fake = new FakeTasks(() => now);
  await db.update(schema.householdSettings).set({ grocery_list: 'gl-groc', chores_list: 'gl-chores' }).where(eq(schema.householdSettings.id, 1));
  fake.addList('gl-groc', 'Groceries');
  fake.addList('gl-costco', 'Costco');
  fake.addList('gl-chores', 'Chores');
  fake.createAt('gl-groc', 'Milk', T0 - 100);
  fake.createAt('gl-groc', 'Eggs', T0 - 90, { completed: true });
  fake.createAt('gl-groc', 'Bread', T0 - 80);
  fake.removeAt(fake.createAt('gl-groc', 'Old', T0 - 70).id, T0 - 60);
  fake.createAt('gl-costco', 'Paper towels', T0 - 50);
  fake.createAt('gl-chores', 'Dishes', T0 - 40);
  await db.insert(schema.listMeta).values({ list_id: 'gl-groc', kind: 'shopping', color: '#1FA36E', emoji: '🛒' });
});

describe('migrateLists', () => {
  it('imports the primary\'s Tasks lists with their items, keeps ticked items and order, and points the grocery setting at the new list', async () => {
    const household = (await loadHousehold(db))!;
    expect(await migrateLists(ctx(household))).toBe('done');

    const rows = await db.select().from(schema.lists).orderBy(schema.lists.position).all();
    expect(rows.map((r) => r.title)).toEqual(['Groceries', 'Costco']);
    expect(rows[0]).toMatchObject({ kind: 'shopping', emoji: '🛒', color: '#1FA36E' });

    const groceries = await db.select().from(schema.listItems).where(eq(schema.listItems.list_id, rows[0]!.id)).all();
    expect(groceries.map((i) => [i.title, i.completed]).sort((a, b) => (a[0] as string).localeCompare(b[0] as string))).toEqual([
      ['Bread', false], ['Eggs', true], ['Milk', false],
    ]);
    // the deleted task is not imported, and the chores list is not a list
    expect(groceries.some((i) => i.title === 'Old')).toBe(false);
    expect(rows.some((r) => r.title === 'Chores')).toBe(false);

    const syncs = await db.select().from(schema.listSyncs).all();
    expect(syncs.map((s) => [s.member_id, s.google_list_id]).sort()).toEqual([['morgan', 'gl-costco'], ['morgan', 'gl-groc']]);
    const groceriesSync = syncs.find((s) => s.google_list_id === 'gl-groc')!;
    expect(groceriesSync).toMatchObject({ list_id: rows[0]!.id, status: 'active', last_pulled_at: T0 });
    const links = await db.select().from(schema.itemLinks).where(eq(schema.itemLinks.sync_id, groceriesSync.id)).all();
    expect(links).toHaveLength(3);
    expect(links.every((l) => l.synced_at === T0)).toBe(true);

    expect((await db.select().from(schema.householdSettings).where(eq(schema.householdSettings.id, 1)).get())?.grocery_list).toBe(rows[0]!.id);
    expect(await env.CACHE.get(MIGRATED_KEY)).not.toBeNull();
  });

  it('pushes nothing for the imported items: no duplicate tasks are created in Google', async () => {
    const household = (await loadHousehold(db))!;
    await migrateLists(ctx(household));
    now = T0 + 10;
    await runListsPass(ctx(household));
    expect(fake.count('createTask')).toBe(0);
    expect(fake.count('updateTask')).toBe(0);
    expect(fake.count('remove')).toBe(0);
  });

  it('runs once: a second call does nothing, and the imported lists stay as they were', async () => {
    const household = (await loadHousehold(db))!;
    await migrateLists(ctx(household));
    const before = await db.select().from(schema.lists).all();
    expect(await migrateLists(ctx(household))).toBe('done');
    expect(await db.select().from(schema.lists).all()).toEqual(before);
  });

  it('waits while the primary is not connected, and imports once Google answers', async () => {
    const household = (await loadHousehold(db))!;
    fake.disconnected = true;
    expect(await migrateLists(ctx(household))).toBe('waiting');
    expect(await db.select().from(schema.lists).all()).toEqual([]);
    expect(await env.CACHE.get(MIGRATED_KEY)).toBeNull();

    fake.disconnected = false;
    expect(await migrateLists(ctx(household))).toBe('done');
    expect((await db.select().from(schema.lists).all()).map((r) => r.title)).toEqual(['Groceries', 'Costco']);
  });

  it('leaves an app that already has lists of its own alone, and records that it is done', async () => {
    await db.insert(schema.lists).values({ id: 'mine', title: 'Mine', kind: 'todo', color: null, emoji: null, position: 0, created_by: null, created_at: 0, archived_at: null });
    const household = (await loadHousehold(db))!;
    expect(await migrateLists(ctx(household))).toBe('done');
    expect((await db.select().from(schema.lists).all()).map((r) => r.id)).toEqual(['mine']);
    expect(await db.select().from(schema.listSyncs).all()).toEqual([]);
    expect(fake.count('changes')).toBe(0);
  });
});
