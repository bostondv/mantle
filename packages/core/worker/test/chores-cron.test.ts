import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { env } from './helpers.ts';
import type { ChoreResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { CHORES_SYNC_KEYS } from '../src/chores/sync.ts';
import { MockTasksProvider } from '../src/providers/mock-tasks.ts';
import { FixedClock } from '../src/providers/mock-misc.ts';
import { clearChores } from './chores-seed.ts';
import { HOME, householdRpc, signedInRequest, type SignedIn } from './helpers.ts';

/** The 5-minute sync (the household's alarm, household/jobs.ts) runs the chores sync for the chosen list, and only then. */
const LIST = 'cron-chores-list';
const db = getDb(env.DB);
const tasks = new MockTasksProvider(db, new FixedClock('America/Toronto'), 'morgan');
let as: SignedIn;

/** Runs the 5-minute job now, as its alarm would (ENV=local schedules nothing). */
async function runCron(): Promise<void> {
  await householdRpc(HOME).runJob('sync');
}

async function setList(list: string | null): Promise<void> {
  await db.update(schema.householdSettings).set({ chores_list: list }).where(eq(schema.householdSettings.id, 1));
}

beforeEach(async () => {
  await clearChores();
  await db.delete(schema.choreTaskLinks);
  await db.delete(schema.mockTasks);
  await db.delete(schema.mockTaskLists);
  await env.CACHE.delete(CHORES_SYNC_KEYS.last);
  await env.CACHE.delete(CHORES_SYNC_KEYS.error);
  await db.insert(schema.mockTaskLists).values({ id: `morgan:${LIST}`, title: 'Chores', position: 0 });
  await setList(null);
  as = await signedInRequest('jamie');
});
afterEach(() => setList(null));

describe('the 5-minute sync', () => {
  it('does nothing while no list is chosen', async () => {
    const res = await as.post('/api/chores', { title: 'Dishes', type: 'chore', up_for_grabs: true });
    expect(((await as.json<ChoreResponse>(res)).chore).title).toBe('Dishes');
    await runCron();
    expect(await env.CACHE.get(CHORES_SYNC_KEYS.last)).toBeNull();
    expect(await tasks.items(LIST)).toEqual([]);
  });

  it('runs the chores sync once a list is chosen, and writes today\'s open chores to it', async () => {
    await as.post('/api/chores', { title: 'Dishes', type: 'chore', up_for_grabs: true });
    await setList(LIST);
    await runCron();
    expect(await env.CACHE.get(CHORES_SYNC_KEYS.last)).not.toBeNull();
    expect((await tasks.items(LIST)).map((t) => t.title)).toEqual(['Dishes']);
  });
});
