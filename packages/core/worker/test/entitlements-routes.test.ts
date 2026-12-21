// The plan's enforcement through the real Worker and the home household object: each refusal is a 402 with the room or feature
// named, the boundary is allowed, nothing is removed after a downgrade, and reads are never refused. The plan is set the way
// the control plane sets it: the object's own setEntitlements RPC.
import { afterEach, describe, expect, it } from 'vitest';
import type { AlbumOnlyResponse, Entitlements, HouseholdResponse, UploadPhotoResponse } from '@fd/shared';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { env, frameSignedIn, HOME, householdRpc, inHousehold, signedInRequest, workerFetch, type SignedIn } from './helpers.ts';

// A capped plan: the numbers are the test's own (apps/cloud/src/plans.ts has the shipped ones; these tests need only the shape).
const CAPPED: Entitlements = {
  plan: 'plus',
  status: 'active',
  grace_until: null,
  trial_until: null,
  limits: { members: 5, frames: 1, photos: 200, photo_bytes: null, ai_imports_per_month: 3 },
  features: { rewards: false, google_tasks: false, google_meals: true, google_backup: false },
};

async function setPlan(entitlements: Entitlements): Promise<void> {
  expect(await householdRpc().setEntitlements(entitlements)).toEqual({ ok: true });
}

const usage = () => householdRpc().usage();

async function keysUnder(prefix: string): Promise<string[]> {
  return (await env.PHOTOS.list({ prefix })).objects.map((o) => o.key);
}

/** Bytes with a JPEG signature (the Worker checks magic bytes only). Different seeds give different content hashes. */
function jpeg(seed: number, size = 2048): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 0xff;
  b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00], 0);
  b.set([0xff, 0xd9], size - 2);
  return b;
}

/** Bytes with a PNG signature. */
function png(seed: number, size = 1024): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 13 + seed) & 0xff;
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return b;
}

/** A multipart request whose content type carries the boundary the body was written with. */
async function multipart(fields: Record<string, Blob | string>): Promise<RequestInit> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, typeof v === 'string' ? v : new File([v], `${k}.bin`));
  const body = new Response(form);
  return { method: 'POST', body: await body.arrayBuffer(), headers: { 'content-type': body.headers.get('content-type')! } };
}

async function newAlbum(as: SignedIn): Promise<string> {
  return ((await as.json<AlbumOnlyResponse>(await as.post('/api/photos/albums', { name: 'Trip' }))).album).id;
}

async function uploadAlbumPhoto(as: SignedIn, album: string, seed: number): Promise<Response> {
  return as.fetch(`/api/photos/albums/${album}/upload`, await multipart({ display: new Blob([jpeg(seed)]), thumb: new Blob([jpeg(seed + 50, 1024)]) }));
}

const refusedBody = (res: Response) => res.clone().json() as Promise<Record<string, unknown>>;

afterEach(async () => {
  await setPlan(SELF_ENTITLEMENTS);
});

describe('members', () => {
  it('a self household adds members without a cap', async () => {
    const as = await signedInRequest('morgan');
    for (const name of ['Quinn', 'Rory', 'Sam']) {
      expect((await as.post('/api/household/members', { name, color: '#123456', kid: true })).status).toBe(201);
    }
  });

  it('adds up to the cap, refuses the next add, and writes nothing for it', async () => {
    const as = await signedInRequest('morgan');
    const before = (await usage()).members;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, members: before + 1 } });
    expect((await as.post('/api/household/members', { name: 'Quinn', color: '#123456', kid: true })).status).toBe(201);
    const refused = await as.post('/api/household/members', { name: 'Rory', color: '#123456', kid: true });
    expect(refused.status).toBe(402);
    expect(await refusedBody(refused)).toEqual({ error: 'plan_limit', limit: 'members', plan: 'plus', max: before + 1 });
    expect((await usage()).members).toBe(before + 1);
  });

  it('after a downgrade below the household size, deletes and hides nothing, reads still work, and adds are refused', async () => {
    const as = await signedInRequest('morgan');
    const before = (await usage()).members;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, members: 1 } });
    const household = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(household.members.length).toBe(before);
    expect((await as.patch('/api/household', { name: 'The Example Family' })).status).toBe(200);
    expect((await as.post('/api/household/members', { name: 'Sam', color: '#123456', kid: true })).status).toBe(402);
  });

  it('two invitations racing for the last seat: one is taken, the other is refused with plan_limit', async () => {
    const before = (await usage()).members;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, members: before + 1 } });
    const [a, b] = await Promise.all([
      householdRpc().acceptInvite({ member_id: 'racer-a', new_member: true, name: 'Racer A', color: '#123456', email: 'racer-a@example.com' }),
      householdRpc().acceptInvite({ member_id: 'racer-b', new_member: true, name: 'Racer B', color: '#123456', email: 'racer-b@example.com' }),
    ]);
    const results = [a, b];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error === 'plan_limit')).toHaveLength(1);
    expect((await usage()).members).toBe(before + 1);
  });
});

describe('frames', () => {
  let seq = 0;

  /** A device starts a pairing; the returned cookie is the device's, and `claim` is what the device does once approved. */
  async function startDevice(): Promise<{ code: string; cookie: string; claim(): Promise<Response> }> {
    const headers = {
      'cf-connecting-ip': `198.51.100.${++seq}`,
      'user-agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/113.0 Safari/537.36',
    };
    const res = await workerFetch('/api/auth/pair/start', { method: 'POST', body: '{}', headers });
    expect(res.status).toBe(200);
    const { code } = (await res.json()) as { code: string };
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
    return {
      code,
      cookie,
      claim: () => workerFetch('/api/auth/pair/claim', { method: 'POST', body: '{}', headers: { ...headers, cookie } }),
    };
  }

  it('refuses to approve a frame past the cap, once the frames already signed in have taken it', async () => {
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, frames: 1 } });
    const as = await signedInRequest('morgan');
    const first = await startDevice();
    expect((await as.post('/api/auth/pair/approve', { code: first.code, kind: 'frame', device_name: 'Hall frame' })).status).toBe(200);
    expect((await first.claim()).status).toBe(200);
    const second = await startDevice();
    const refused = await as.post('/api/auth/pair/approve', { code: second.code, kind: 'frame', device_name: 'Den frame' });
    expect(refused.status).toBe(402);
    expect(await refusedBody(refused)).toEqual({ error: 'plan_limit', limit: 'frames', plan: 'plus', max: 1 });
  });

  it('a phone is not a frame: approving one is never refused for the frames cap', async () => {
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, frames: 0 } });
    const as = await signedInRequest('morgan');
    const phone = await startDevice();
    const res = await as.post('/api/auth/pair/approve', { code: phone.code, kind: 'phone', device_name: 'Phone' });
    expect(res.status).not.toBe(402);
  });
});

describe('photos, drawings and recipe photos share one byte room', () => {
  it('refuses an album photo past the count cap before writing anything', async () => {
    const as = await signedInRequest('morgan');
    const album = await newAlbum(as);
    const before = (await usage()).photos;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, photos: before + 1 } });
    expect((await uploadAlbumPhoto(as, album, 1)).status).toBe(201);
    const displays = (await keysUnder('display/')).length;
    const refused = await uploadAlbumPhoto(as, album, 2);
    expect(refused.status).toBe(402);
    expect(await refusedBody(refused)).toEqual({ error: 'plan_limit', limit: 'photos', plan: 'plus', max: before + 1 });
    expect((await keysUnder('display/')).length).toBe(displays);
    expect((await usage()).photos).toBe(before + 1);
  });

  it('counts album, drawing and recipe bytes together, refuses what passes the cap, and gives bytes back on delete', async () => {
    const as = await signedInRequest('morgan');
    const album = await newAlbum(as);
    const start = (await usage()).photo_bytes;
    const albumBytes = 2048 + 1024;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, photo_bytes: start + albumBytes } });

    const uploaded = await uploadAlbumPhoto(as, album, 11);
    expect(uploaded.status).toBe(201);
    const { photo } = (await uploaded.json()) as Extract<UploadPhotoResponse, { skipped: false }>;
    expect((await usage()).photo_bytes).toBe(start + albumBytes);

    // one byte more than the room left is refused, and the bucket keeps nothing for it
    const drawingKeys = (await keysUnder('drawings/')).length;
    const drawing = await as.fetch('/api/drawings', await multipart({ image: new Blob([png(12, 64)]), thumb: new Blob([png(13, 64)]), width: '10', height: '10' }));
    expect(drawing.status).toBe(402);
    expect(await refusedBody(drawing)).toEqual({ error: 'plan_limit', limit: 'photo_bytes', plan: 'plus', max: start + albumBytes });
    expect((await keysUnder('drawings/')).length).toBe(drawingKeys);

    const recipe = await as.fetch('/api/recipes/photo', await multipart({ photo: new Blob([jpeg(14, 64)]) }));
    expect(recipe.status).toBe(402);
    expect((await usage()).photo_bytes).toBe(start + albumBytes);

    expect((await as.del(`/api/photos/${photo.id}`)).status).toBe(200);
    expect((await usage()).photo_bytes).toBe(start);
  });

  it('refuses a drawing whose bytes pass the cap, with nothing left in the bucket', async () => {
    const as = await signedInRequest('morgan');
    const start = (await usage()).photo_bytes;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, photo_bytes: start } });
    const before = (await keysUnder('drawings/')).length;
    const res = await as.fetch('/api/drawings', await multipart({ image: new Blob([png(15, 64)]), thumb: new Blob([png(16, 64)]), width: '10', height: '10' }));
    expect(res.status).toBe(402);
    expect((await keysUnder('drawings/')).length).toBe(before);
    expect((await usage()).photo_bytes).toBe(start);
  });
});

describe('rewards and stars', () => {
  it('refuses rewards writes on a plan without rewards, and still reads them', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(CAPPED);
    expect((await as.get('/api/rewards')).status).toBe(200);
    const writes = [
      await as.post('/api/rewards', { name: 'Movie night', cost: 5 }),
      await as.patch('/api/rewards/any', { cost: 6 }),
      await as.del('/api/rewards/any'),
      await as.post('/api/rewards/any/redeem', { profile_id: 'morgan' }),
      await as.post('/api/stars', { profile_id: 'morgan', delta: 1 }),
    ];
    for (const res of writes) {
      expect(res.status).toBe(402);
      expect(await refusedBody(res)).toEqual({ error: 'plan_limit', feature: 'rewards', plan: 'plus' });
    }
  });
});

describe('Google features', () => {
  it('refuses Tasks writes on a plan without google_tasks', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(CAPPED);
    const refusals = [
      await as.put('/api/lists/any/syncs/me', { google_list_id: 'x' }),
      await as.put('/api/me/chore-mirror', { google_list_id: 'x' }),
      await as.patch('/api/household', { chores_list: 'x' }),
    ];
    for (const res of refusals) {
      expect(res.status).toBe(402);
      expect(await refusedBody(res)).toEqual({ error: 'plan_limit', feature: 'google_tasks', plan: 'plus' });
    }
  });

  it('refuses turning the meals calendar on without google_meals, and lets it be turned off', async () => {
    const as = await signedInRequest('morgan');
    await setPlan({ ...CAPPED, features: { ...CAPPED.features, google_meals: false } });
    const on = await as.patch('/api/household', { meals_to_calendar: true });
    expect(on.status).toBe(402);
    expect(await refusedBody(on)).toEqual({ error: 'plan_limit', feature: 'google_meals', plan: 'plus' });
    expect((await as.patch('/api/household', { meals_to_calendar: false })).status).toBe(200);
  });

  it('refuses the Drive backup on a plan without google_backup', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(CAPPED);
    const res = await as.post('/api/google/backup', {});
    expect(res.status).toBe(402);
    expect(await refusedBody(res)).toEqual({ error: 'plan_limit', feature: 'google_backup', plan: 'plus' });
  });
});

describe('AI recipe imports', () => {
  it('charges one import per request that reaches the model, and refuses the one past the month cap', async () => {
    const as = await signedInRequest('morgan');
    const start = (await usage()).ai_imports_this_month;
    await setPlan({ ...CAPPED, limits: { ...CAPPED.limits, ai_imports_per_month: start + 1 } });
    const first = await as.post('/api/import', { input: 'Lemon pasta: boil 200 g pasta, toss with two lemons and olive oil.' });
    expect(first.status).not.toBe(402);
    expect((await usage()).ai_imports_this_month).toBe(start + 1);
    const second = await as.post('/api/import', { input: 'Tomato soup: simmer six tomatoes with an onion and stock.' });
    expect(second.status).toBe(402);
    expect(await refusedBody(second)).toEqual({ error: 'plan_limit', limit: 'ai_imports_per_month', plan: 'plus', max: start + 1 });
    expect((await usage()).ai_imports_this_month).toBe(start + 1);
  });
});

describe('GET /api/household carries the plan; the usage is for adults', () => {
  it('gives an adult the plan and the usage, and a frame the plan alone', async () => {
    await setPlan(CAPPED);
    const as = await signedInRequest('morgan');
    const body = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(body.plan).toEqual(CAPPED);
    expect(body.usage).toEqual(await usage());
    const frame = await frameSignedIn();
    const framed = await frame.json<HouseholdResponse>(await frame.get('/api/household'));
    expect(framed.plan).toEqual(CAPPED);
    expect(framed.usage).toBeUndefined();
  });
});

describe('the plan the object stores', () => {
  it('refuses a push that does not parse, and keeps the one before it', async () => {
    await setPlan(CAPPED);
    const bad = { ...CAPPED, status: 'grace', grace_until: null };
    expect(await householdRpc().setEntitlements(bad)).toEqual({ ok: false, error: 'invalid' });
    const as = await signedInRequest('morgan');
    const body = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(body.plan).toEqual(CAPPED);
  });

  it('is the self edition, unlimited, until something is pushed', async () => {
    const as = await signedInRequest('morgan');
    const body = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(body.plan).toEqual(SELF_ENTITLEMENTS);
  });
});

describe('a push of the plan the object already holds', () => {
  // The control plane pushes every household's plan each hour (its reconcile): a push that changes nothing writes nothing and logs nothing.
  const PLUS: Entitlements = {
    plan: 'plus',
    status: 'active',
    grace_until: null,
    trial_until: null,
    limits: { members: null, frames: null, photos: null, photo_bytes: 25_000_000_000, ai_imports_per_month: 200 },
    features: { rewards: true, google_tasks: true, google_meals: true, google_backup: true },
  };
  const planLogs = () =>
    inHousehold(HOME, (storage) => Number(storage.sql.exec("SELECT COUNT(*) AS n FROM household_log WHERE action = 'plan.set'").toArray()[0]!.n));

  it('an identical push is accepted and logs nothing; a changed plan is logged once', async () => {
    await setPlan(CAPPED);
    const before = await planLogs();
    await setPlan(CAPPED);
    expect(await planLogs()).toBe(before);
    await setPlan(PLUS);
    expect(await planLogs()).toBe(before + 1);
    await setPlan(PLUS);
    expect(await planLogs()).toBe(before + 1);
  });
});
