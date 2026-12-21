// A household on no plan (`none`) is read-only: each write is refused 402 plan_required before its route runs, and each read
// works. The plan is set the way the control plane sets it (the object's setEntitlements RPC). The same writes go through on a
// trial, so the refusal is the plan's, not the request's.
import { afterEach, describe, expect, it } from 'vitest';
import type { AlbumOnlyResponse, Entitlements, HouseholdResponse } from '@fd/shared';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { DESTROY_HEADER } from '../src/routes/household.ts';
import { householdRpc, householdSend, ORIGIN, requestsWith, signedInRequest, workerFetch, type SignedIn } from './helpers.ts';

const DAY = 86_400_000;

// No plan: every room is empty and no feature is on (the hosted numbers are in apps/cloud/src/plans.ts).
const NONE: Entitlements = {
  plan: 'none',
  status: 'active',
  grace_until: null,
  trial_until: null,
  limits: { members: 0, frames: 0, photos: 0, photo_bytes: 0, ai_imports_per_month: 0 },
  features: { rewards: false, google_tasks: false, google_meals: false, google_backup: false },
};

// A trial: every room open and every feature on (the test's own numbers; only the shape matters here).
const TRIAL: Entitlements = {
  plan: 'trial',
  status: 'active',
  grace_until: null,
  trial_until: Date.now() + 14 * DAY,
  limits: { members: null, frames: null, photos: null, photo_bytes: null, ai_imports_per_month: null },
  features: { rewards: true, google_tasks: true, google_meals: true, google_backup: true },
};

const REFUSED = { error: 'plan_required', plan: 'none' };

async function setPlan(entitlements: Entitlements): Promise<void> {
  expect(await householdRpc().setEntitlements(entitlements)).toEqual({ ok: true });
}

const usage = () => householdRpc().usage();

/** Bytes with a JPEG signature (the Worker checks magic bytes only). Different seeds give different content hashes. */
function jpeg(seed: number, size = 2048): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 0xff;
  b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00], 0);
  b.set([0xff, 0xd9], size - 2);
  return b;
}

/** A multipart request whose content type carries the boundary the body was written with. */
async function multipart(fields: Record<string, Blob | string>): Promise<RequestInit> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, typeof v === 'string' ? v : new File([v], `${k}.bin`));
  const body = new Response(form);
  return { method: 'POST', body: await body.arrayBuffer(), headers: { 'content-type': body.headers.get('content-type')! } };
}

/** The writes a household makes day to day, each on a valid body. The album is one made before the plan lapsed. */
function writesTo(as: SignedIn, album: string): [string, () => Promise<Response>][] {
  return [
    ['a list', () => as.post('/api/lists', { title: 'Camping', kind: 'todo' })],
    [
      'a calendar event',
      () =>
        as.post('/api/calendar/events', {
          title: 'Ballet',
          start: '2026-10-15T16:00:00-04:00',
          end: '2026-10-15T17:00:00-04:00',
          all_day: false,
          member_ids: [],
        }),
    ],
    [
      'a chore',
      () =>
        as.post('/api/chores', {
          title: 'Dishes',
          type: 'chore',
          emoji: null,
          profile_ids: ['morgan'],
          up_for_grabs: false,
          rrule: null,
          start_date: '2026-10-15',
        }),
    ],
    ['a planned meal', () => as.put('/api/meals/2026-10-15/dinner', { free_text: 'Soup' })],
    [
      'an album photo',
      async () => as.fetch(`/api/photos/albums/${album}/upload`, await multipart({ display: new Blob([jpeg(1)]), thumb: new Blob([jpeg(51, 1024)]) })),
    ],
    ['a household member', () => as.post('/api/household/members', { name: 'Quinn', color: '#123456', kid: true })],
  ];
}

afterEach(async () => {
  await setPlan(SELF_ENTITLEMENTS);
});

describe('a household on no plan', () => {
  it('refuses every add and change with 402 plan_required, and writes nothing', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(TRIAL);
    const album = (await as.json<AlbumOnlyResponse>(await as.post('/api/photos/albums', { name: 'Trip' }))).album.id;
    await setPlan(NONE);
    const lists = await (await as.get('/api/lists')).text();
    const before = await usage();
    for (const [what, write] of writesTo(as, album)) {
      const res = await write();
      expect(res.status, what).toBe(402);
      expect(await res.json(), what).toEqual(REFUSED);
    }
    expect(await (await as.get('/api/lists')).text()).toBe(lists);
    expect(await usage()).toEqual(before);
  });

  it('lets the same writes through on a trial: the refusal was the plan, not the request', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(TRIAL);
    const album = (await as.json<AlbumOnlyResponse>(await as.post('/api/photos/albums', { name: 'Trip' }))).album.id;
    for (const [what, write] of writesTo(as, album)) {
      expect((await write()).status, what).toBeLessThan(300);
    }
  });

  it('still reads everything it had', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(NONE);
    for (const path of [
      '/api/lists',
      '/api/calendar/events?from=2026-10-01&to=2026-10-31',
      '/api/chores',
      '/api/meals?from=2026-10-01&to=2026-10-31',
      '/api/today',
      '/api/household',
      '/api/photos/albums',
    ]) {
      expect((await as.get(path)).status, path).toBe(200);
    }
  });

  it('refuses before the route reads the body: an invalid body is 402 here, and 400 on a plan', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(NONE);
    expect((await as.post('/api/household/members', {})).status).toBe(402);
    await setPlan(TRIAL);
    expect((await as.post('/api/household/members', {})).status).toBe(400);
  });

  it('answers an anonymous write with 401 from the sign-in gate, not 402 from the plan', async () => {
    await setPlan(NONE);
    const res = await workerFetch('/api/lists', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Camping', kind: 'todo' }),
    });
    expect(res.status).toBe(401);
  });

  it('still exports the household', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(NONE);
    expect((await as.get('/api/household/export')).status).toBe(200);
  });

  it('still lets the primary delete the household: a wrong name is the route refusal, a right one is the delete', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(NONE);
    // the household's own app, without the front: the front destroys the object when the delete is answered, which would end the file
    const direct = requestsWith(as.cookie, householdSend());
    const { name } = await direct.json<HouseholdResponse>(await direct.get('/api/household'));
    expect((await direct.post('/api/household/delete', { confirm: `${name} x` })).status).toBe(400);
    const deleted = await direct.post('/api/household/delete', { confirm: name });
    expect(deleted.status).toBe(200);
    expect(deleted.headers.get(DESTROY_HEADER)).toBe('household');
  });

  it('still lets its members sign out', async () => {
    const as = await signedInRequest('jamie');
    await setPlan(NONE);
    const res = await as.post('/api/auth/signout', {});
    expect(res.status).toBe(200);
  });

  it('still reaches the local test routes', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(NONE);
    expect((await as.post('/api/test/state', {})).status).toBe(200);
  });
});

describe('the self edition', () => {
  it('is never refused a write', async () => {
    const as = await signedInRequest('morgan');
    await setPlan(SELF_ENTITLEMENTS);
    expect((await as.post('/api/lists', { title: 'Self', kind: 'todo' })).status).toBeLessThan(300);
  });
});
