import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import type { ChoreMirrorInfo, ListSyncInfo, ListSyncsResponse, MySyncsResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { loadHousehold } from '../src/household.ts';
import { getProviders } from '../src/providers/index.ts';
import { MockTasksProvider } from '../src/providers/mock-tasks.ts';
import { FixedClock } from '../src/providers/mock-misc.ts';
import type { AppEnv } from '../src/env.ts';
import { meSyncRoutes } from '../src/routes/me-sync.ts';
import { clearChores } from './chores-seed.ts';
import { env, frameSignedIn, signedInRequest, type SignedIn } from './helpers.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';

// The Google Tasks syncs as the app serves them: each adult's list bindings (mounted under /api/lists) and "My chores"
// (/api/me, mounted in index.ts). The /api/me routes are exercised here through a small app with the same variables.
const db = getDb(env.DB);
const clock = new FixedClock('America/Toronto');
let h: Awaited<ReturnType<typeof loadHousehold>>;

/** The /api/me routes, as a session of the given member (a frame when null). Variables are set the way index.ts sets them. */
function meApp(member: string | null) {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('db', db);
    c.set('household', h!);
    c.set('providers', getProviders(c.env, db, h!));
    c.set('plan', SELF_ENTITLEMENTS);
    c.set('session', member
      ? { id: 's', kind: 'phone', member_id: member, device_name: 'Test phone', expires_at: 0 }
      : { id: 's', kind: 'frame', member_id: null, device_name: 'Kitchen', expires_at: 0 });
    await next();
  });
  app.route('/api/me', meSyncRoutes);
  const call = (path: string, init: RequestInit = {}): Promise<Response> =>
    Promise.resolve(app.request(path, { ...init, headers: { 'content-type': 'application/json', ...init.headers } }, env));
  return {
    get: (path: string) => call(path),
    put: (path: string, body: unknown) => call(path, { method: 'PUT', body: JSON.stringify(body) }),
    del: (path: string) => call(path, { method: 'DELETE' }),
  };
}

const jamieTasks = () => new MockTasksProvider(db, clock, 'jamie');

beforeAll(async () => {
  h = await loadHousehold(db);
});

beforeEach(async () => {
  await clearChores();
  await resetLists();
  await seedAppLists();
});

describe('a list\'s bindings (PUT/GET/DELETE /api/lists/:id/syncs)', () => {
  it('binds a new Tasks list named after the app list, and pushes its items into it', async () => {
    const as = await signedInRequest('jamie');
    const res = await as.put('/api/lists/groceries/syncs/me', { create: true });
    expect(res.status).toBe(200);
    const sync = await as.json<ListSyncInfo>(res);
    expect(sync).toMatchObject({ list_id: 'groceries', member_id: 'jamie', status: 'active', error: null, last_pulled_at: expect.any(Number) });

    const created = (await jamieTasks().lists()).find((l) => l.id === sync.google_list_id);
    expect(created?.title).toBe('Groceries');
    const titles = (await jamieTasks().items(sync.google_list_id)).map((t) => t.title);
    expect(titles).toContain('Birthday candles');
    expect(titles).toHaveLength(32);

    const listed = await as.json<ListSyncsResponse>(await as.get('/api/lists/groceries/syncs'));
    expect(listed.syncs).toEqual([expect.objectContaining({ list_id: 'groceries', member_id: 'jamie', member_name: expect.any(String), google_list_id: sync.google_list_id })]);
  });

  it('an item added to the list afterwards reaches the binding at once', async () => {
    const as = await signedInRequest('jamie');
    const sync = await as.json<ListSyncInfo>(await as.put('/api/lists/groceries/syncs/me', { create: true }));
    expect((await as.post('/api/lists/groceries/items', { title: 'Mangoes' })).status).toBe(201);
    expect((await jamieTasks().items(sync.google_list_id)).map((t) => t.title)).toContain('Mangoes');
  });

  it('refuses a Google list that another list of the same adult already syncs with, and one that does not exist', async () => {
    const as = await signedInRequest('jamie');
    const sync = await as.json<ListSyncInfo>(await as.put('/api/lists/groceries/syncs/me', { create: true }));
    const dup = await as.put('/api/lists/costco/syncs/me', { google_list_id: sync.google_list_id });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: 'list_in_use' });
    expect((await as.put('/api/lists/costco/syncs/me', { google_list_id: 'no-such-list' })).status).toBe(404);
    expect((await as.put('/api/lists/nope/syncs/me', { create: true })).status).toBe(404);
    expect((await as.put('/api/lists/groceries/syncs/me', { google_list_id: '' })).status).toBe(400);
  });

  it('DELETE unlinks the caller only: the Google list and its tasks stay', async () => {
    const as = await signedInRequest('jamie');
    const sync = await as.json<ListSyncInfo>(await as.put('/api/lists/groceries/syncs/me', { create: true }));
    expect((await as.del('/api/lists/groceries/syncs/me')).status).toBe(204);
    expect(await as.json<ListSyncsResponse>(await as.get('/api/lists/groceries/syncs'))).toEqual({ syncs: [] });
    expect((await jamieTasks().lists()).some((l) => l.id === sync.google_list_id)).toBe(true);
    expect((await jamieTasks().items(sync.google_list_id))).toHaveLength(32);
    expect((await as.del('/api/lists/groceries/syncs/me')).status).toBe(404);
  });

  it('archiving a bound list unlinks it and leaves Google alone', async () => {
    const as = await signedInRequest('jamie');
    const sync = await as.json<ListSyncInfo>(await as.put('/api/lists/costco/syncs/me', { create: true }));
    expect((await as.del('/api/lists/costco')).status).toBe(204);
    expect(await db.select().from(schema.listSyncs).where(eq(schema.listSyncs.list_id, 'costco')).all()).toEqual([]);
    expect((await jamieTasks().lists()).some((l) => l.id === sync.google_list_id)).toBe(true);
  });

  it('a frame cannot bind a list', async () => {
    const frame = await frameSignedIn();
    expect((await frame.put('/api/lists/groceries/syncs/me', { create: true })).status).toBe(403);
    expect((await frame.get('/api/lists/groceries/syncs')).status).toBe(200);
  });
});

describe('my syncs (GET /api/me/syncs, /api/me/chore-mirror)', () => {
  it('lists the caller\'s list bindings, with the chores mirror off', async () => {
    const as = await signedInRequest('jamie');
    await as.put('/api/lists/groceries/syncs/me', { create: true });
    const body = (await (await meApp('jamie').get('/api/me/syncs')).json()) as MySyncsResponse;
    expect(body.lists).toEqual([expect.objectContaining({ list_id: 'groceries', title: 'Groceries', status: 'active', error: null })]);
    expect(body.chores).toBeNull();
  });

  it('binds and unbinds "My chores" to a new or an existing Tasks list', async () => {
    const app = meApp('jamie');
    const created = await app.put('/api/me/chore-mirror', { create: true });
    expect(created.status).toBe(200);
    const mirror = await created.json() as ChoreMirrorInfo;
    expect(mirror).toMatchObject({ member_id: 'jamie', status: 'active', error: null });
    expect((await jamieTasks().lists()).find((l) => l.id === mirror.google_list_id)?.title).toBe('My chores');

    expect(((await (await app.get('/api/me/syncs')).json()) as MySyncsResponse).chores).toMatchObject({ google_list_id: mirror.google_list_id });
    expect((await app.del('/api/me/chore-mirror')).status).toBe(204);
    expect(((await (await app.get('/api/me/syncs')).json()) as MySyncsResponse).chores).toBeNull();
    expect((await app.del('/api/me/chore-mirror')).status).toBe(404);
  });

  it('refuses a Google list that is already a list binding, and a list that does not exist', async () => {
    const as = await signedInRequest('jamie');
    const sync = await as.json<ListSyncInfo>(await as.put('/api/lists/groceries/syncs/me', { create: true }));
    const app = meApp('jamie');
    const dup = await app.put('/api/me/chore-mirror', { google_list_id: sync.google_list_id });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: 'list_in_use' });
    expect((await app.put('/api/me/chore-mirror', { google_list_id: 'no-such-list' })).status).toBe(404);
  });

  it('frames have no Google syncs of their own', async () => {
    const app = meApp(null);
    expect((await app.get('/api/me/syncs')).status).toBe(403);
    expect((await app.put('/api/me/chore-mirror', { create: true })).status).toBe(403);
    expect((await app.del('/api/me/chore-mirror')).status).toBe(403);
  });
});
