/**
 * The local seed route (front/local.ts): POST /api/test/seed hands a household's statements and decoded images to that
 * household's object, and refuses everything else. The object is a stand-in that records what it is given: the object's own
 * checks are in seed.test.ts, and the wiring to the real object is the front's and the object's to make.
 */
import { describe, expect, it } from 'vitest';
import { LOCAL_HOUSEHOLDS, localRoutes, SEED_PATH } from '../src/front/local.ts';
import type { HostEnv } from '../src/env.ts';
import type { SeedInput } from '../src/household/seed.ts';

interface Call {
  household: string;
  input: SeedInput;
}

/**
 * A local environment whose household bindings record every seed and every plan pushed with it. `failWith` makes the object refuse
 * the seed; `refusePlan` makes it refuse the plan (its own validation says no).
 */
function localEnv(overrides: Partial<Record<string, unknown>> = {}, failWith?: string, refusePlan = false) {
  const calls: Call[] = [];
  const plans: unknown[] = [];
  const HOUSEHOLD = {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      seed: async (input: SeedInput) => {
        calls.push({ household: id.name, input });
        if (failWith) throw new Error(failWith);
        return { statements: input.statements.length, images: input.images.length };
      },
      setEntitlements: async (input: unknown) => {
        plans.push(input);
        return refusePlan ? { ok: false as const, error: 'invalid' as const } : { ok: true as const };
      },
    }),
  };
  const env = { ENV: 'local', HOUSEHOLD, ...overrides } as unknown as HostEnv;
  return { env, calls, plans };
}

/** A trial as the hosted entry computes it (apps/cloud/src/plans.ts): paid limits, and the day the trial ends. */
const TRIAL = {
  plan: 'trial',
  status: 'active',
  grace_until: null,
  trial_until: Date.parse('2026-12-28T12:00:00Z'),
  limits: { members: null, frames: null, photos: null, photo_bytes: 25_000_000_000, ai_imports_per_month: 200 },
  features: { rewards: true, google_tasks: true, google_meals: true, google_backup: true },
};

const jsonPost = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const seedBody = (over: Record<string, unknown> = {}) => ({
  household: 'demo',
  statements: ['DELETE FROM "lists";', 'INSERT INTO "lists" ("id", "title") VALUES (\'a\', \'A\');'],
  images: [{ key: 'display/a.webp', base64: Buffer.from([1, 2, 3]).toString('base64'), contentType: 'image/webp' }],
  ...over,
});

const post = (env: HostEnv, path: string, init: RequestInit) => localRoutes.request(path, init, env);

describe('POST /api/test/seed in a local environment', () => {
  it('hands the statements and the decoded images to the named household, and reports the counts', async () => {
    const { env, calls } = localEnv();
    const res = await post(env, SEED_PATH, jsonPost(seedBody({ household: 'demo2' })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, household: 'demo2', statements: 2, images: 1 });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.household).toBe('demo2');
    expect(calls[0]!.input.statements).toEqual(seedBody().statements);
    const [image] = calls[0]!.input.images;
    expect(image!.key).toBe('display/a.webp');
    expect(image!.contentType).toBe('image/webp');
    expect(Array.from(image!.bytes)).toEqual([1, 2, 3]);
  });

  it('addresses only the fixed local households', async () => {
    expect([...LOCAL_HOUSEHOLDS]).toEqual(['home', 'demo', 'demo2']);
    const { env, calls } = localEnv();
    for (const household of ['family', 'Demo', '../demo', '']) {
      const res = await post(env, SEED_PATH, jsonPost(seedBody({ household })));
      expect(res.status, household).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('accepts a request with no Origin (a script) or a localhost Origin, and refuses any other site', async () => {
    const { env, calls } = localEnv();
    expect((await post(env, SEED_PATH, jsonPost(seedBody()))).status).toBe(200);
    expect((await post(env, SEED_PATH, jsonPost(seedBody(), { origin: 'http://localhost:5173' }))).status).toBe(200);
    expect((await post(env, SEED_PATH, jsonPost(seedBody(), { origin: 'http://127.0.0.1:5199' }))).status).toBe(200);

    const refused = await post(env, SEED_PATH, jsonPost(seedBody(), { origin: 'https://evil.example' }));
    expect(refused.status).toBe(403);
    expect(calls).toHaveLength(3);
  });

  it('refuses a body that is not JSON, so a cross-site form cannot send one', async () => {
    const { env, calls } = localEnv();
    const res = await post(env, SEED_PATH, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(seedBody()) });
    expect(res.status).toBe(415);
    expect(calls).toHaveLength(0);
  });

  it('refuses a body that does not match the format, and an image that is not base64', async () => {
    const { env, calls } = localEnv();
    expect((await post(env, SEED_PATH, jsonPost('{not json'))).status).toBe(400);
    expect((await post(env, SEED_PATH, jsonPost(seedBody({ statements: [] })))).status).toBe(400);
    expect((await post(env, SEED_PATH, jsonPost(seedBody({ unexpected: true })))).status).toBe(400);
    const badImage = await post(env, SEED_PATH, jsonPost(seedBody({ images: [{ key: 'display/a.webp', base64: '%%%' }] })));
    expect(badImage.status).toBe(400);
    expect(await badImage.json()).toMatchObject({ error: 'bad_request', message: 'an image is not base64' });
    expect(calls).toHaveLength(0);
  });

  it('a household object that refuses the seed answers 500 with its message, and the route does not retry', async () => {
    const { env, calls } = localEnv({}, 'seed refused: statement 1 writes a runtime table');
    const res = await post(env, SEED_PATH, jsonPost(seedBody()));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'seed_failed', message: 'seed refused: statement 1 writes a runtime table' });
    expect(calls).toHaveLength(1);
  });
});

describe('the seed route outside a local environment', () => {
  it('answers 404 for every method, and reaches no household', async () => {
    const { env, calls } = localEnv({ ENV: 'production' });
    expect((await post(env, SEED_PATH, jsonPost(seedBody()))).status).toBe(404);
    expect((await post(env, SEED_PATH, { method: 'GET' })).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('answers 404 for a GET of the seed path in a local environment too (only POST exists)', async () => {
    const { env } = localEnv();
    expect((await post(env, SEED_PATH, { method: 'GET' })).status).toBe(404);
  });
});

describe('the plan a seed carries', () => {
  it('is stored after the rows, through the object’s own plan push', async () => {
    const { env, calls, plans } = localEnv();
    const res = await post(env, SEED_PATH, jsonPost(seedBody({ household: 'demo', entitlements: TRIAL })));
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(plans).toEqual([TRIAL]);
  });

  it('is left out when the seed carries none, so a self-hosted seed keeps the plan it has', async () => {
    const { env, plans } = localEnv();
    expect((await post(env, SEED_PATH, jsonPost(seedBody({ household: 'home' })))).status).toBe(200);
    expect(plans).toHaveLength(0);
  });

  it('a plan outside the format is refused before any row is written', async () => {
    const { env, calls, plans } = localEnv();
    const bad = [{ ...TRIAL, trial_until: null }, { ...TRIAL, plan: 'free' }, { ...TRIAL, status: 'grace' }];
    for (const entitlements of bad) {
      const res = await post(env, SEED_PATH, jsonPost(seedBody({ entitlements })));
      expect(res.status, JSON.stringify(entitlements)).toBe(400);
    }
    expect(calls).toHaveLength(0);
    expect(plans).toHaveLength(0);
  });

  it('a plan the object refuses answers 500, so the seed is not reported as done', async () => {
    const { env, plans } = localEnv({}, undefined, true);
    const res = await post(env, SEED_PATH, jsonPost(seedBody({ entitlements: TRIAL })));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'seed_failed', message: 'the plan was refused' });
    expect(plans).toHaveLength(1);
  });
});
