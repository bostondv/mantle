import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Chore, ChoreResponse, ChoresResponse, HouseholdConfig } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { loadHousehold } from '../src/household.ts';
import { bindChoreMirror, choreMirrorOf, MY_CHORES_TITLE, runMirrorPass, unbindChoreMirror } from '../src/chores/member-sync.ts';
import { SYNC_NOTE } from '../src/chores/sync.ts';
import type { SyncCtx } from '../src/lists/ctx.ts';
import { FixedClock } from '../src/providers/mock-misc.ts';
import { MockTasksProvider } from '../src/providers/mock-tasks.ts';
import { env, signedInRequest, type SignedIn } from './helpers.ts';
import { clearChores } from './chores-seed.ts';
import { resetLists } from './lists-seed.ts';

// "My chores to my Tasks" (chores/member-sync.ts) against the mock Tasks of ENV=local: jamie's copy lives in her namespace.
const TODAY = '2026-10-12';
const TOMORROW = '2026-10-13';
const db = getDb(env.DB);
const clock = new FixedClock('America/Toronto');
let h: HouseholdConfig;
let as: SignedIn;
let listId: string;

const ctx = (): SyncCtx => ({ env, db, household: h, clock });
const tasks = () => new MockTasksProvider(db, clock, 'jamie');
const pass = () => runMirrorPass(ctx());
const board = async (date = TODAY) => as.json<ChoresResponse>(await as.get(`/api/chores?date=${date}`));
const copyOf = async (title: string) => (await tasks().items(listId)).find((t) => t.title.endsWith(title));
const makeChore = async (body: Record<string, unknown>): Promise<Chore> => {
  const res = await as.post('/api/chores', body);
  expect(res.status).toBe(201);
  return (await as.json<ChoreResponse>(res)).chore;
};
const dishes = (extra: Record<string, unknown> = {}) => ({
  title: 'Dishes', emoji: '🍽️', type: 'chore', profile_ids: ['jamie'], start_date: TODAY, ...extra,
});

beforeEach(async () => {
  await clearChores();
  await resetLists();
  await db.delete(schema.memberChoreLinks);
  await db.delete(schema.choreMirrors);
  h = (await loadHousehold(db))!;
  as = await signedInRequest('jamie');
  const mirror = await bindChoreMirror(ctx(), 'jamie', { create: true });
  if (mirror === 'not_found' || mirror === 'in_use') throw new Error(mirror);
  listId = mirror.google_list_id;
  expect(await tasks().lists()).toEqual([expect.objectContaining({ id: listId, title: MY_CHORES_TITLE })]);
});
afterEach(async () => {
  await unbindChoreMirror(db, 'jamie');
});

describe('my chores to my Tasks', () => {
  it('an assigned chore due today is copied once into the list, with the sync note', async () => {
    await makeChore(dishes());
    await pass();
    const items = await tasks().items(listId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: '🍽️ Dishes', completed: false });
    await pass();
    expect(await tasks().items(listId)).toHaveLength(1);
    expect((await tasks().changes(listId, null))[0]!.notes).toBe(SYNC_NOTE);
  });

  it('a tick in the app completes the copy, and an untick reopens it', async () => {
    const chore = await makeChore(dishes());
    await pass();
    expect((await as.post(`/api/chores/${chore.id}/complete`, { date: TODAY, profile_id: 'jamie' })).status).toBe(200);
    expect((await copyOf('Dishes'))!.completed).toBe(true);

    const undo = await as.del(`/api/chores/${chore.id}/complete`, { body: JSON.stringify({ date: TODAY, profile_id: 'jamie' }) });
    expect(undo.status).toBe(200);
    expect((await copyOf('Dishes'))!.completed).toBe(false);
  });

  it('a tick in Google is a completion for the member, and an untick there undoes it', async () => {
    const chore = await makeChore(dishes());
    await pass();
    const copy = (await copyOf('Dishes'))!;
    await tasks().update(listId, copy.id, { completed: true });
    await pass();
    expect((await board()).occurrences.find((o) => o.chore_id === chore.id)).toMatchObject({ done: true, profile_id: 'jamie', completed_by: 'jamie' });
    expect(await db.select().from(schema.completions).where(eq(schema.completions.chore_id, chore.id)).all()).toEqual([
      expect.objectContaining({ profile_id: 'jamie', completed_by: 'jamie', date: TODAY }),
    ]);

    await tasks().update(listId, copy.id, { completed: false });
    await pass();
    expect((await board()).occurrences.find((o) => o.chore_id === chore.id)).toMatchObject({ done: false });
  });

  it('deleting the copy in Google skips that day\'s copy of the chore', async () => {
    const chore = await makeChore(dishes());
    await pass();
    await tasks().remove(listId, (await copyOf('Dishes'))!.id);
    await pass();
    expect((await board()).occurrences.some((o) => o.chore_id === chore.id)).toBe(false);
  });

  it('renaming the chore renames the copy, and deleting the chore removes it', async () => {
    const chore = await makeChore(dishes());
    await pass();
    expect((await as.patch(`/api/chores/${chore.id}`, { title: 'Wash up' })).status).toBe(200);
    expect((await copyOf('Wash up'))?.title).toBe('🍽️ Wash up');

    expect((await as.del(`/api/chores/${chore.id}`)).status).toBe(200);
    expect(await tasks().items(listId)).toEqual([]);
  });

  it('only chores due today and assigned to the member are copied: routines, up-for-grabs chores and later days stay in the app', async () => {
    await makeChore(dishes({ title: 'Brush teeth', type: 'routine', daypart: 'morning', emoji: null }));
    await makeChore({ title: 'Fold towels', type: 'chore', up_for_grabs: true, start_date: TODAY });
    await makeChore(dishes({ title: 'Tomorrow only', start_date: TOMORROW, emoji: null }));
    await pass();
    expect((await tasks().items(listId)).map((t) => t.title)).toEqual([]);
    await makeChore(dishes({ title: 'Recycling', emoji: null }));
    await pass();
    expect((await tasks().items(listId)).map((t) => t.title)).toEqual(['Recycling']);
  });

  it('a task added in Google comes into the app as a chore for the member', async () => {
    await tasks().add(listId, { title: 'Call the plumber', notes: 'Ask about the sink' });
    await pass();
    const day = await board();
    expect(day.occurrences.find((o) => o.title === 'Call the plumber')).toMatchObject({ profile_id: 'jamie', notes: 'Ask about the sink', up_for_grabs: false });
    const copies = await db.select().from(schema.memberChoreLinks).all();
    expect(copies.map((c) => c.member_id)).toEqual(['jamie']);
  });

  it('unbinding forgets the copies and leaves the Google list as it is', async () => {
    await makeChore(dishes());
    await pass();
    expect(await unbindChoreMirror(db, 'jamie')).toBe(true);
    expect(await choreMirrorOf(db, 'jamie')).toBeUndefined();
    expect(await db.select().from(schema.memberChoreLinks).where(eq(schema.memberChoreLinks.member_id, 'jamie')).all()).toEqual([]);
    expect((await tasks().items(listId)).map((t) => t.title)).toEqual(['🍽️ Dishes']);
    expect(await unbindChoreMirror(db, 'jamie')).toBe(false);
  });

  it('a chore assigned to someone else is not copied to this mirror', async () => {
    await makeChore(dishes());
    const chore = await makeChore(dishes({ title: 'Bins', emoji: null, profile_ids: ['morgan'] }));
    await pass();
    const links = await db.select().from(schema.memberChoreLinks).where(and(eq(schema.memberChoreLinks.chore_id, chore.id))).all();
    expect(links).toEqual([]);
  });
});
