import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { getDb, schema } from '../src/db/index.ts';
import { loadHousehold } from '../src/household.ts';
import { DISCONNECTED, LIST_GONE, type SyncCtx } from '../src/lists/ctx.ts';
import { addItem, moveItem, moveToList, pushMove } from '../src/lists/items.ts';
import { GoogleApiError } from '../src/google/api.ts';
import { pushItems, runListsPass } from '../src/lists/sync.ts';
import { bindList } from '../src/lists/syncs.ts';
import type { HouseholdConfig } from '@fd/shared';
import type { Clock } from '../src/providers/types.ts';
import { env } from './helpers.ts';
import { resetLists } from './lists-seed.ts';
import { FakeTasks } from './tasks-fake.ts';

// The sync engine against an in-memory Google (FakeTasks), with the test's clock: Google-side edits take explicit times.
const db = getDb(env.DB);
const T0 = 10_000;
let now = T0;
const clock: Clock = { now: () => now, timezone: 'America/Toronto', fixed: true };
let h: HouseholdConfig;
let fakes = new Map<string, FakeTasks>();

const fakeFor = (member: string): FakeTasks => {
  let f = fakes.get(member);
  if (!f) {
    f = new FakeTasks(() => now);
    fakes.set(member, f);
  }
  return f;
};
const ctx = (): SyncCtx => ({ env, db, household: h, clock, tasks: fakeFor });
const gl = (member: string) => `gl-${member}`;
const titles = (member: string): string[] => fakeFor(member).live(gl(member)).map((t) => t.title).sort();
const taskOf = (member: string, title: string) => fakeFor(member).live(gl(member)).find((t) => t.title === title)!;
const syncOf = async (member: string) => db.select().from(schema.listSyncs).where(and(eq(schema.listSyncs.list_id, 'party'), eq(schema.listSyncs.member_id, member))).get();
const itemTitled = async (title: string) => db.select().from(schema.listItems).where(and(eq(schema.listItems.list_id, 'party'), eq(schema.listItems.title, title))).get();

/** Binds the member's Google list (created in the fake first) to the app's Party list. */
async function bind(member: string) {
  const f = fakeFor(member);
  if (!f.lists_.has(gl(member))) f.addList(gl(member), 'Party');
  const list = await db.select().from(schema.lists).where(eq(schema.lists.id, 'party')).get();
  const out = await bindList(ctx(), list!, member, { google_list_id: gl(member) });
  if (out === 'not_found' || out === 'in_use') throw new Error(out);
  return out.sync;
}

/** An item edited in the app at `at`: the row changes, then the change is pushed to every binding. */
async function editItem(id: string, set: Partial<typeof schema.listItems.$inferInsert>, at: number) {
  now = at;
  await db.update(schema.listItems).set({ ...set, updated_at: at }).where(eq(schema.listItems.id, id));
  await pushItems(ctx(), 'party', [id]);
}

beforeEach(async () => {
  await resetLists();
  await db.insert(schema.lists).values({ id: 'party', title: 'Party', kind: 'todo', color: null, emoji: null, position: 0, created_by: null, created_at: 0, archived_at: null });
  for (const [id, title, position, completed] of [['b1', 'Balloons', 0, false], ['c1', 'Cake', 1, false], ['k1', 'Candles', 2, true]] as const) {
    await db.insert(schema.listItems).values({ id, list_id: 'party', title, notes: null, completed, position, created_by: null, created_at: 0, updated_at: 0, deleted_at: null });
  }
  await db.update(schema.householdSettings).set({ grocery_list: null }).where(eq(schema.householdSettings.id, 1));
  h = (await loadHousehold(db))!;
  fakes = new Map();
  now = T0;
});

describe('binding and the immediate push', () => {
  it('a new binding creates each item once in Google, and later passes create nothing more', async () => {
    await bind('morgan');
    const f = fakeFor('morgan');
    expect(f.count('createTask')).toBe(3);
    expect(titles('morgan')).toEqual(['Balloons', 'Candles', 'Cake'].sort());
    expect(f.live(gl('morgan')).find((t) => t.title === 'Candles')!.completed).toBe(true);

    now = T0 + 5;
    await runListsPass(ctx());
    expect(f.count('createTask')).toBe(3);
    expect(f.count('updateTask')).toBe(0);
    expect((await syncOf('morgan'))).toMatchObject({ status: 'active', error: null });
  });

  it('an app change reaches every active binding at once: an add, a tick and a delete', async () => {
    await bind('morgan');
    await bind('jamie');
    now = T0 + 10;
    const juice = await addItem(ctx(), 'party', 'Juice', undefined, 'morgan');
    expect(titles('morgan')).toContain('Juice');
    expect(titles('jamie')).toContain('Juice');

    await editItem(juice.id, { completed: true }, T0 + 20);
    expect(taskOf('jamie', 'Juice').completed).toBe(true);

    await editItem(juice.id, { deleted_at: T0 + 30 }, T0 + 30);
    expect(titles('morgan')).not.toContain('Juice');
    expect(titles('jamie')).not.toContain('Juice');
    expect(await db.select().from(schema.itemLinks).where(eq(schema.itemLinks.item_id, juice.id)).all()).toHaveLength(0);
  });

  it('a Google failure on an immediate push is kept as pending and retried by the next pass', async () => {
    await bind('morgan');
    fakeFor('morgan').failNext('createTask', new Error('boom'));
    now = T0 + 10;
    const juice = await addItem(ctx(), 'party', 'Juice', undefined, 'morgan');
    expect(titles('morgan')).not.toContain('Juice');
    expect((await syncOf('morgan'))?.status).toBe('active');

    now = T0 + 20;
    await runListsPass(ctx());
    expect(titles('morgan')).toContain('Juice');
    expect(await db.select().from(schema.itemLinks).where(eq(schema.itemLinks.item_id, juice.id)).get()).toMatchObject({ synced_at: T0 + 20 });
  });
});

describe('pulling changes made in Google', () => {
  it('a task made in Google joins the list, and the other bindings get it', async () => {
    await bind('morgan');
    await bind('jamie');
    fakeFor('morgan').createAt(gl('morgan'), 'Napkins', T0 + 40);
    now = T0 + 50;
    await runListsPass(ctx());
    expect(await itemTitled('Napkins')).toMatchObject({ updated_at: T0 + 40, completed: false });
    expect(titles('jamie')).toContain('Napkins');
  });

  it('a changed task merges when Google is newer, and the change fans out to the other binding', async () => {
    await bind('morgan');
    await bind('jamie');
    const writesBefore = fakeFor('jamie').count('updateTask');
    fakeFor('morgan').editAt(taskOf('morgan', 'Balloons').id, { title: 'Balloons (red)' }, T0 + 60);
    now = T0 + 70;
    await runListsPass(ctx());
    expect(await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'b1')).get()).toMatchObject({ title: 'Balloons (red)', updated_at: T0 + 60 });
    expect(titles('jamie')).toContain('Balloons (red)');
    expect(fakeFor('jamie').count('updateTask')).toBe(writesBefore + 1);
    // morgan itself is not written back for its own change
    expect(fakeFor('morgan').count('updateTask')).toBe(0);
  });

  it('a tick or a rename made in Google changes the item but keeps every position', async () => {
    await bind('morgan');
    const positions = (rows: { id: string; position: number }[]) => Object.fromEntries(rows.map((i) => [i.id, i.position]));
    const before = positions(await db.select().from(schema.listItems).where(eq(schema.listItems.list_id, 'party')).all());
    fakeFor('morgan').editAt(taskOf('morgan', 'Balloons').id, { completed: true, title: 'Balloons (red)' }, T0 + 60);
    now = T0 + 70;
    await runListsPass(ctx());
    const after = await db.select().from(schema.listItems).where(eq(schema.listItems.list_id, 'party')).all();
    expect(positions(after)).toEqual(before);
    expect(after.find((i) => i.id === 'b1')).toMatchObject({ completed: true, title: 'Balloons (red)' });
  });

  it('an echo of our own write is skipped: a later pass changes nothing and writes nothing', async () => {
    await bind('morgan');
    await bind('jamie');
    await editItem('c1', { title: 'Cake (chocolate)' }, T0 + 100);
    const counts = [fakeFor('morgan').count('updateTask'), fakeFor('jamie').count('updateTask')];
    now = T0 + 110;
    await runListsPass(ctx());
    now = T0 + 120;
    await runListsPass(ctx());
    expect([fakeFor('morgan').count('updateTask'), fakeFor('jamie').count('updateTask')]).toEqual(counts);
    expect((await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'c1')).get())?.title).toBe('Cake (chocolate)');
  });

  it('last writer wins: an older Google edit loses to a newer app edit, and the app value goes back to Google', async () => {
    await bind('morgan');
    await editItem('c1', { title: 'Cake (chocolate)' }, T0 + 100);
    fakeFor('morgan').editAt(taskOf('morgan', 'Cake (chocolate)').id, { title: 'Cake (vanilla)' }, T0 + 50);
    now = T0 + 110;
    await runListsPass(ctx());
    expect((await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'c1')).get())?.title).toBe('Cake (chocolate)');
    expect(taskOf('morgan', 'Cake (chocolate)').title).toBe('Cake (chocolate)');
  });

  it('a deletion in Google is a tombstone here, and the delete goes to the other bindings', async () => {
    await bind('morgan');
    await bind('jamie');
    fakeFor('morgan').removeAt(taskOf('morgan', 'Balloons').id, T0 + 60);
    now = T0 + 70;
    await runListsPass(ctx());
    expect((await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'b1')).get())?.deleted_at).not.toBeNull();
    expect(titles('jamie')).not.toContain('Balloons');
  });

  it('a tombstone is not revived by a later Google edit, and its pending delete still goes', async () => {
    await bind('morgan');
    await bind('jamie');
    fakeFor('jamie').failNext('remove', new Error('boom'));
    await editItem('c1', { deleted_at: T0 + 100 }, T0 + 100);
    expect(titles('jamie')).toContain('Cake');
    expect(titles('morgan')).not.toContain('Cake');

    fakeFor('jamie').editAt(taskOf('jamie', 'Cake').id, { title: 'Cake, again' }, T0 + 150);
    now = T0 + 160;
    await runListsPass(ctx());
    expect((await db.select().from(schema.listItems).where(eq(schema.listItems.id, 'c1')).get())?.deleted_at).not.toBeNull();
    expect(titles('jamie')).not.toContain('Cake, again');
    expect(await db.select().from(schema.itemLinks).where(eq(schema.itemLinks.item_id, 'c1')).all()).toHaveLength(0);
  });

  it('a task that already exists on the first pass is matched to an item by title, not copied', async () => {
    fakeFor('morgan').addList(gl('morgan'), 'Party');
    fakeFor('morgan').createAt(gl('morgan'), 'balloons', T0 - 5);
    await bind('morgan');
    expect((await db.select().from(schema.listItems).where(eq(schema.listItems.list_id, 'party')).all()).filter((i) => i.title.toLowerCase() === 'balloons')).toHaveLength(1);
    expect(fakeFor('morgan').count('createTask')).toBe(2);
  });
});

describe('stopped bindings', () => {
  it('a Google list that is gone stops the binding with the list message; choosing a list resumes it', async () => {
    await bind('morgan');
    fakeFor('morgan').removeList(gl('morgan'));
    now = T0 + 10;
    await runListsPass(ctx());
    expect(await syncOf('morgan')).toMatchObject({ status: 'error', error: LIST_GONE });

    const callsBefore = fakeFor('morgan').count('changes');
    await runListsPass(ctx());
    expect(fakeFor('morgan').count('changes')).toBe(callsBefore);

    fakeFor('morgan').addList('gl-new', 'Party');
    const list = await db.select().from(schema.lists).where(eq(schema.lists.id, 'party')).get();
    const out = await bindList(ctx(), list!, 'morgan', { google_list_id: 'gl-new' });
    expect(out).toMatchObject({ sync: { status: 'active', error: null, google_list_id: 'gl-new' } });
  });

  it('a disconnected member stops with the disconnect message, and resumes when Google answers again', async () => {
    await bind('morgan');
    fakeFor('morgan').disconnected = true;
    now = T0 + 10;
    await runListsPass(ctx());
    expect(await syncOf('morgan')).toMatchObject({ status: 'error', error: DISCONNECTED });
    await runListsPass(ctx());
    expect(await syncOf('morgan')).toMatchObject({ status: 'error', error: DISCONNECTED });

    fakeFor('morgan').disconnected = false;
    now = T0 + 20;
    await runListsPass(ctx());
    expect(await syncOf('morgan')).toMatchObject({ status: 'active', error: null });
  });
});

describe('moving an item', () => {
  it('moves the task in each binding to follow the task of the item before it', async () => {
    await bind('morgan');
    const f = fakeFor('morgan');
    // Balloons, Cake, Candles(ticked): put Cake first
    const out = await moveItem(ctx(), 'party', 'c1', null);
    if (out === 'bad_target') throw new Error(out);
    await pushMove(ctx(), 'party', 'c1', out.previous);
    expect(f.count('moveTask')).toBe(1);
    expect(f.live(gl('morgan')).filter((t) => !t.completed).map((t) => t.title)).toEqual(['Cake', 'Balloons']);
    // and back after Balloons
    const back = await moveItem(ctx(), 'party', 'c1', 'b1');
    if (back === 'bad_target') throw new Error(back);
    await pushMove(ctx(), 'party', 'c1', back.previous);
    expect(f.live(gl('morgan')).filter((t) => !t.completed).map((t) => t.title)).toEqual(['Balloons', 'Cake']);
  });

  it('a failed move in Google leaves the app order and does not throw', async () => {
    await bind('morgan');
    fakeFor('morgan').failNext('moveTask', new GoogleApiError('tasks', 503));
    const out = await moveItem(ctx(), 'party', 'c1', null);
    if (out === 'bad_target') throw new Error(out);
    await pushMove(ctx(), 'party', 'c1', out.previous);
    expect((await itemTitled('Cake'))!.position).toBeLessThan((await itemTitled('Balloons'))!.position);
  });
});

describe('due dates', () => {
  it('a due date is pushed on create, on update and cleared with null', async () => {
    await bind('morgan');
    const f = fakeFor('morgan');
    now = T0 + 10;
    const row = await addItem(ctx(), 'party', 'Pay deposit', undefined, 'morgan', { due: '2026-10-20' });
    expect(taskOf('morgan', 'Pay deposit').due).toBe('2026-10-20');
    await editItem(row.id, { due: '2026-10-25' }, T0 + 20);
    expect(taskOf('morgan', 'Pay deposit').due).toBe('2026-10-25');
    await editItem(row.id, { due: null }, T0 + 30);
    expect(taskOf('morgan', 'Pay deposit').due).toBeNull();
    expect(f.count('createTask')).toBe(4);
  });

  it('a due date set in Google reaches the item, and a pass with nothing changed does not churn', async () => {
    await bind('morgan');
    const f = fakeFor('morgan');
    const task = taskOf('morgan', 'Cake');
    f.editAt(task.id, { due: '2026-10-30' }, T0 + 100);
    now = T0 + 200;
    await runListsPass(ctx());
    expect((await itemTitled('Cake'))!.due).toBe('2026-10-30');
    const updates = f.count('updateTask');
    now = T0 + 300;
    await runListsPass(ctx());
    expect(f.count('updateTask')).toBe(updates);
    expect((await itemTitled('Cake'))!.due).toBe('2026-10-30');
    // a task made in Google with a due is imported with it
    f.createAt(gl('morgan'), 'From Google', T0 + 350, { due: '2026-11-02' });
    now = T0 + 400;
    await runListsPass(ctx());
    expect((await itemTitled('From Google'))!.due).toBe('2026-11-02');
  });
});

describe('moving an item to another list', () => {
  async function bindGarden(member: string) {
    await db.insert(schema.lists).values({ id: 'garden', title: 'Garden', kind: 'todo', color: null, emoji: null, position: 1, created_by: null, created_at: 0, archived_at: null });
    const f = fakeFor(member);
    f.addList('gl2', 'Garden');
    const list = await db.select().from(schema.lists).where(eq(schema.lists.id, 'garden')).get();
    const out = await bindList(ctx(), list!, member, { google_list_id: 'gl2' });
    if (out === 'not_found' || out === 'in_use') throw new Error(out);
  }

  it('removes the task from the old Google list, creates it in the new one, and a later pull does not bring it back', async () => {
    await bind('morgan');
    await bindGarden('morgan');
    const f = fakeFor('morgan');
    const before = await itemTitled('Cake');
    now = T0 + 50;
    const moved = await moveToList(ctx(), before!, 'garden');
    expect(moved.list_id).toBe('garden');
    expect(titles('morgan')).toEqual(['Balloons', 'Candles']);
    expect(f.live('gl2').map((t) => t.title)).toEqual(['Cake']);
    now = T0 + 100;
    await runListsPass(ctx());
    expect(titles('morgan')).toEqual(['Balloons', 'Candles']);
    expect(f.live('gl2').map((t) => t.title)).toEqual(['Cake']);
    const live = await db.select().from(schema.listItems).where(eq(schema.listItems.title, 'Cake')).all();
    expect(live.filter((i) => !i.deleted_at).map((i) => i.list_id)).toEqual(['garden']);
  });

  it('a transient Google failure on the old list is retried by the pass, never duplicated', async () => {
    await bind('morgan');
    await bindGarden('morgan');
    const f = fakeFor('morgan');
    f.failNext('remove', new GoogleApiError('tasks', 503));
    now = T0 + 50;
    await moveToList(ctx(), (await itemTitled('Cake'))!, 'garden');
    expect(titles('morgan')).toContain('Cake'); // still there for now
    now = T0 + 100;
    await runListsPass(ctx());
    expect(titles('morgan')).not.toContain('Cake');
    expect(f.live('gl2').map((t) => t.title)).toEqual(['Cake']);
    expect((await db.select().from(schema.listItems).where(eq(schema.listItems.title, 'Cake')).all()).filter((i) => !i.deleted_at)).toHaveLength(1);
  });
});
