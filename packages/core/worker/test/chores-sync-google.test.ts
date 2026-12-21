import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '../src/db/index.ts';
import { CHORES_SYNC_KEYS, SYNC_NOTE, syncChoresToTasks } from '../src/chores/sync.ts';
import { FIXED_NOW, FixedClock } from '../src/providers/mock-misc.ts';
import { GoogleTasksProvider } from '../src/providers/google-tasks.ts';
import type { Providers } from '../src/providers/index.ts';
import { clearChores } from './chores-seed.ts';
import { connectAccount, env, json, PRIMARY, resetGoogle, stubGoogle, type Seen } from './google-fake.ts';

// The Google adapter against a stubbed Google: the change feed's query, and a pass that creates and then reads back.
const db = getDb(env.DB);
const clock = new FixedClock('America/Toronto');
const providers = { clock, tasks: new GoogleTasksProvider(env, PRIMARY) } as unknown as Providers;
const TASKS = '/tasks/v1/lists/L1/tasks';

beforeEach(async () => {
  await clearChores();
  await db.delete(schema.choreTaskLinks);
  await env.CACHE.delete(CHORES_SYNC_KEYS.last);
  await env.CACHE.delete(CHORES_SYNC_KEYS.error);
  await resetGoogle();
  await connectAccount();
  await db.update(schema.householdSettings).set({ chores_list: 'L1' }).where(eq(schema.householdSettings.id, 1));
});
afterEach(() => vi.restoreAllMocks());

describe('changes', () => {
  it('asks for updated items with deleted and hidden ones, and maps them', async () => {
    const g = stubGoogle(() =>
      json({
        items: [
          { id: 't1', title: 'Gone', status: 'needsAction', deleted: true, updated: '2026-10-11T10:00:00.000Z' },
          { id: 't2', title: 'Cleared', status: 'completed', hidden: true, updated: '2026-10-11T11:00:00.000Z' },
          { id: 't3', title: 'Done', status: 'completed', due: '2026-10-12T00:00:00.000Z', notes: 'n', updated: '2026-10-11T12:00:00.000Z' },
        ],
      }),
    );
    const since = Date.parse('2026-10-10T00:00:00.000Z');
    const changes = await providers.tasks.changes('L1', since);
    const q = g.api()[0]!.url.searchParams;
    expect(q.get('updatedMin')).toBe('2026-10-10T00:00:00.000Z');
    expect(q.get('showDeleted')).toBe('true');
    expect(q.get('showHidden')).toBe('true');
    expect(q.get('showCompleted')).toBe('true');
    expect(changes).toEqual([
      { id: 't1', title: 'Gone', notes: null, due: null, completed: false, deleted: true, cleared: false, updated_at: Date.parse('2026-10-11T10:00:00.000Z'), position: 0 },
      { id: 't2', title: 'Cleared', notes: null, due: null, completed: true, deleted: false, cleared: true, updated_at: Date.parse('2026-10-11T11:00:00.000Z'), position: 0 },
      { id: 't3', title: 'Done', notes: 'n', due: '2026-10-12', completed: true, deleted: false, cleared: false, updated_at: Date.parse('2026-10-11T12:00:00.000Z'), position: 0 },
    ]);
  });

  it('sends no updatedMin for a first read', async () => {
    const g = stubGoogle(() => json({ items: [] }));
    await providers.tasks.changes('L1', null);
    expect(g.api()[0]!.url.searchParams.has('updatedMin')).toBe(false);
  });
});

describe('a pass against Google', () => {
  it('creates the task with a date-only due, then reads changes since the last pass without creating again', async () => {
    await db.insert(schema.chores).values({
      id: 'ch-dishes', title: 'Dishes', emoji: '🍽️', type: 'chore', up_for_grabs: true, start_date: '2026-10-12', stars: 0,
    });
    let created: Record<string, unknown> | null = null;
    const g = stubGoogle((s: Seen) => {
      if (s.url.pathname === '/tasks/v1/users/@me/lists') return json({ items: [{ id: 'L1', title: 'Chores' }] });
      if (s.url.pathname === TASKS && s.method === 'POST') {
        const body = JSON.parse(s.text) as Record<string, unknown>;
        created = { id: 'g1', ...body, status: 'needsAction', updated: '2026-10-12T19:20:00.000Z' };
        return json(created);
      }
      if (s.url.pathname === TASKS) return json({ items: created ? [created] : [] });
      return undefined;
    });

    expect(await syncChoresToTasks(env, db, providers)).toBe('ok');
    const post = g.api().find((s) => s.method === 'POST')!;
    expect(JSON.parse(post.text)).toMatchObject({ title: '🍽️ Dishes', due: '2026-10-12T00:00:00.000Z', notes: SYNC_NOTE });
    expect(await db.select().from(schema.choreTaskLinks)).toMatchObject([{ chore_id: 'ch-dishes', date: '2026-10-12', task_id: 'g1' }]);

    expect(await syncChoresToTasks(env, db, providers)).toBe('ok');
    expect(g.api().filter((s) => s.method === 'POST')).toHaveLength(1);
    const reads = g.api().filter((s) => s.method === 'GET' && s.url.pathname === TASKS);
    expect(reads.at(-1)!.url.searchParams.get('updatedMin')).toBe(new Date(FIXED_NOW).toISOString());
  });

  it('reports not connected without a request when the account is gone', async () => {
    await resetGoogle();
    const g = stubGoogle(() => json({ items: [] }));
    expect(await syncChoresToTasks(env, db, providers)).toBe('not_connected');
    expect(g.api()).toEqual([]);
  });
});
