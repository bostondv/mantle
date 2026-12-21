import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Chore, ChoreResponse, ChoresResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { CHORES_SYNC_KEYS, SYNC_NOTE, syncChoresToTasks, type ChoresSyncResult } from '../src/chores/sync.ts';
import { FixedClock } from '../src/providers/mock-misc.ts';
import { MockTasksProvider } from '../src/providers/mock-tasks.ts';
import type { Providers } from '../src/providers/index.ts';
import { GoogleTasksProvider } from '../src/providers/google-tasks.ts';
import { clearChores } from './chores-seed.ts';
import { env, signedInRequest, type SignedIn } from './helpers.ts';
import { PRIMARY, resetGoogle } from './google-fake.ts';

// The app clock is fixed to Mon 2026-10-12 15:20 America/Toronto.
const TODAY = '2026-10-12';
const LIST = 'chores-list';
const db = getDb(env.DB);
const clock = new FixedClock('America/Toronto');
const tasks = new MockTasksProvider(db, clock, 'morgan');
const providers = { clock, tasks } as unknown as Providers;
let as: SignedIn;

const pass = (): Promise<ChoresSyncResult> => syncChoresToTasks(env, db, providers);
const setList = (list: string | null) => db.update(schema.householdSettings).set({ chores_list: list }).where(eq(schema.householdSettings.id, 1));
const items = () => tasks.items(LIST);
const links = () => db.select().from(schema.choreTaskLinks);
const board = async (date = TODAY) => as.json<ChoresResponse>(await as.get(`/api/chores?date=${date}`));
const makeChore = async (body: Record<string, unknown>): Promise<Chore> => {
  const res = await as.post('/api/chores', body);
  expect(res.status).toBe(201);
  return (await as.json<ChoreResponse>(res)).chore;
};
const dishes = () => ({ title: 'Dishes', emoji: '🍽️', type: 'chore', up_for_grabs: true });

/** Counts every call to the Tasks provider from now on, including the ones the routes make on their own instances. */
function watchTasks() {
  const p = MockTasksProvider.prototype;
  const spies = [
    vi.spyOn(p, 'lists'), vi.spyOn(p, 'items'), vi.spyOn(p, 'add'), vi.spyOn(p, 'update'),
    vi.spyOn(p, 'remove'), vi.spyOn(p, 'changes'), vi.spyOn(p, 'clearCompleted'),
  ];
  return () => spies.reduce((n, s) => n + s.mock.calls.length, 0);
}

async function reset() {
  await clearChores();
  await db.delete(schema.choreTaskLinks);
  await db.delete(schema.mockTasks);
  await db.delete(schema.mockTaskLists);
  await setList(null);
  await env.CACHE.delete(CHORES_SYNC_KEYS.last);
  await env.CACHE.delete(CHORES_SYNC_KEYS.error);
  await db.insert(schema.mockTaskLists).values({ id: `morgan:${LIST}`, title: 'Chores', position: 0 });
}

beforeEach(async () => {
  await reset();
  as = await signedInRequest('jamie');
});
afterEach(() => vi.restoreAllMocks());

describe('off', () => {
  it('makes no provider calls while chores_list is null', async () => {
    await makeChore(dishes());
    const calls = watchTasks();
    expect(await pass()).toBe('off');
    const [chore] = await db.select().from(schema.chores);
    await as.post(`/api/chores/${chore!.id}/complete`, { date: TODAY, profile_id: 'jamie' });
    await as.del(`/api/chores/${chore!.id}/complete`, { body: JSON.stringify({ date: TODAY, profile_id: 'jamie' }) });
    expect(calls()).toBe(0);
    expect(await items()).toEqual([]);
  });

  it('skips quietly when Google is not connected, with no request sent', async () => {
    await resetGoogle();
    await setList(LIST);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const google = { clock, tasks: new GoogleTasksProvider(env, PRIMARY) } as unknown as Providers;
    expect(await syncChoresToTasks(env, db, google)).toBe('not_connected');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('app to Google', () => {
  it('creates a task for each due household chore, and only those', async () => {
    const d = await makeChore(dishes());
    await makeChore({ title: 'Brush', type: 'routine', profile_ids: ['nora'], rrule: 'FREQ=DAILY', daypart: 'evening' });
    await makeChore({ title: 'Mow', type: 'chore', profile_ids: ['morgan'] });
    await setList(LIST);
    expect(await pass()).toBe('ok');
    expect((await items()).map((i) => [i.title, i.due, i.notes])).toEqual([['🍽️ Dishes', TODAY, SYNC_NOTE]]);
    expect((await links()).map((l) => [l.chore_id, l.date, l.list_id])).toEqual([[d.id, TODAY, LIST]]);
  });

  it('is idempotent: a second pass creates nothing new', async () => {
    await makeChore(dishes());
    await setList(LIST);
    await pass();
    const add = vi.spyOn(tasks, 'add');
    expect(await pass()).toBe('ok');
    expect(add).not.toHaveBeenCalled();
    expect(await items()).toHaveLength(1);
    expect(await links()).toHaveLength(1);
  });

  it('gives a late copy a task dated the day it was due', async () => {
    const late = await makeChore({ ...dishes(), start_date: '2026-10-10' });
    await setList(LIST);
    await pass();
    expect((await items()).map((i) => [i.title, i.due])).toEqual([['🍽️ Dishes', '2026-10-10']]);
    expect((await links()).map((l) => [l.chore_id, l.date])).toEqual([[late.id, '2026-10-10']]);
  });

  it('completing in the app completes the task, and unticking reopens it', async () => {
    const d = await makeChore(dishes());
    await setList(LIST);
    await pass();
    await as.post(`/api/chores/${d.id}/complete`, { date: TODAY, profile_id: 'jamie' });
    expect((await items())[0]!.completed).toBe(true);
    await as.del(`/api/chores/${d.id}/complete`, { body: JSON.stringify({ date: TODAY, profile_id: 'jamie' }) });
    expect((await items())[0]!.completed).toBe(false);
  });

  it('a failed completion write is left pending and retried by the next pass', async () => {
    const d = await makeChore(dishes());
    await setList(LIST);
    await pass();
    const update = vi.spyOn(MockTasksProvider.prototype, 'update').mockRejectedValueOnce(new Error('google tasks 500'));
    await as.post(`/api/chores/${d.id}/complete`, { date: TODAY, profile_id: 'jamie' });
    expect(update).toHaveBeenCalledTimes(1);
    expect((await items())[0]!.completed).toBe(false);
    expect((await links())[0]!.synced_at).toBeNull();
    await pass();
    expect((await items())[0]!.completed).toBe(true);
    expect((await links())[0]!.synced_at).not.toBeNull();
  });

  it('a new title renames the open task', async () => {
    const d = await makeChore(dishes());
    await setList(LIST);
    await pass();
    const res = await as.patch(`/api/chores/${d.id}`, { title: 'Wash up' });
    expect(res.status).toBe(200);
    expect((await items())[0]!.title).toBe('🍽️ Wash up');
  });

  it('archiving the chore removes its open tasks', async () => {
    const d = await makeChore(dishes());
    await setList(LIST);
    await pass();
    expect((await as.del(`/api/chores/${d.id}`)).status).toBe(200);
    expect(await items()).toEqual([]);
    expect(await links()).toEqual([]);
  });
});

describe('Google to app', () => {
  it('a task completed in Google completes the copy, with no stars and no ledger row', async () => {
    const d = await makeChore({ ...dishes(), stars: 2 });
    await setList(LIST);
    await pass();
    const [task] = await items();
    await tasks.update(LIST, task!.id, { completed: true });
    expect(await pass()).toBe('ok');
    const rows = await db.select().from(schema.completions).where(eq(schema.completions.chore_id, d.id));
    expect(rows).toMatchObject([{ profile_id: null, date: TODAY, completed_by: 'google-tasks', stars_awarded: 0 }]);
    expect(await db.select().from(schema.starLedger)).toEqual([]);
    const b = await board();
    expect(b.occurrences.find((o) => o.chore_id === d.id)).toMatchObject({ done: true, completed_by: 'google-tasks' });
  });

  it('a task reopened in Google removes a completion that Google made', async () => {
    const d = await makeChore(dishes());
    await setList(LIST);
    await pass();
    const [task] = await items();
    await tasks.update(LIST, task!.id, { completed: true });
    await pass();
    await tasks.update(LIST, task!.id, { completed: false });
    await pass();
    expect(await db.select().from(schema.completions).where(eq(schema.completions.chore_id, d.id))).toEqual([]);
    expect((await board()).occurrences.find((o) => o.chore_id === d.id)?.done).toBe(false);
  });

  it('a task deleted in Google skips that copy', async () => {
    const d = await makeChore(dishes());
    await setList(LIST);
    await pass();
    const [task] = await items();
    await tasks.remove(LIST, task!.id);
    await pass();
    expect(await db.select().from(schema.exceptions).where(eq(schema.exceptions.chore_id, d.id)))
      .toMatchObject([{ date: TODAY, kind: 'skip', moved_to: null }]);
    expect(await links()).toEqual([]);
    expect((await board()).occurrences.some((o) => o.chore_id === d.id)).toBe(false);
    await pass();
    expect(await items()).toEqual([]);
  });

  it('imports an unlinked open task as a one-off up-for-grabs chore, once', async () => {
    await setList(LIST);
    const task = await tasks.add(LIST, { title: 'Water plants', due: '2026-10-14' });
    await pass();
    const created = await db.select().from(schema.chores).where(eq(schema.chores.title, 'Water plants'));
    expect(created).toMatchObject([{ up_for_grabs: true, type: 'chore', created_by: 'google-tasks', start_date: '2026-10-14', rrule: null }]);
    expect(await links()).toMatchObject([{ chore_id: created[0]!.id, date: '2026-10-14', task_id: task.id }]);
    await pass();
    expect(await db.select().from(schema.chores).where(eq(schema.chores.title, 'Water plants'))).toHaveLength(1);
  });

  it('does not import a task this sync made whose link is gone', async () => {
    await setList(LIST);
    await tasks.add(LIST, { title: 'Orphan', notes: SYNC_NOTE });
    await pass();
    expect(await db.select().from(schema.chores)).toEqual([]);
  });
});

describe('list gone', () => {
  it('a 404 for the list sets the error flag and stops until the setting changes', async () => {
    await makeChore(dishes());
    await setList('gone-list');
    expect(await pass()).toBe('list_missing');
    expect(await env.CACHE.get<{ list: string }>(CHORES_SYNC_KEYS.error, 'json')).toMatchObject({ list: 'gone-list' });

    const calls = watchTasks();
    expect(await pass()).toBe('stopped');
    const tick = await as.post(`/api/chores/${(await db.select().from(schema.chores))[0]!.id}/complete`, { date: TODAY, profile_id: 'jamie' });
    expect(tick.status).toBe(200);
    expect(calls()).toBe(0);

    // the copy was ticked in the app while stopped, so once the list is back there is nothing open to create
    await setList(LIST);
    expect(await pass()).toBe('ok');
    expect(await env.CACHE.get(CHORES_SYNC_KEYS.error)).toBeNull();
    expect(await items()).toEqual([]);
    expect(await db.select().from(schema.completions)).toHaveLength(1);
  });
});
