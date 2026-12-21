/**
 * Test helpers shared by every area's tests.
 *
 *   const as = await signedInRequest('morgan');       // dev-signin as a member (default morgan)
 *   const res = await as.get('/api/household');
 *   const res2 = await as.post('/api/calendar/events', { ... });
 *   const kiosk = await frameSignedIn('Kitchen frame'); // a wall frame: no member
 *   await anonRequest('/api/household');              // no session
 *
 * All helpers send a same-origin Origin header and JSON content type on non-GET, as the app does. Requests go through the real
 * Worker (the front, then the household object) with the test bindings. The test household is `home`, a fresh object per test
 * file, loaded with the example household by setup.ts. `env` is the Worker's bindings with the home household's own stores:
 * DB (a D1 shim over its SQLite), CACHE (its key-value store) and PHOTOS (its prefix in the shared bucket). SHARED_CACHE is
 * the real KV, as the app sees it.
 *
 * The bindings are the test Worker's (ENV=local, mock providers), and a household object reads its settings from them. A test
 * that needs other settings runs the household app itself with them: see `householdFetch` and `PRODUCTION`.
 */
import { env as bindings, exports } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { getDb } from '../src/db/index.ts';
import { createFront } from '../src/front/app.ts';
import { createHouseholdApp } from '../src/household/app.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { hashToken } from '../src/auth/session.ts';
import type { Env, HostEnv } from '../src/env.ts';
import type { HouseholdRpc } from '../src/household/do.ts';
import { scopedCredential } from '../src/household/id.ts';
import { scopedBucket } from '../src/household/photos.ts';
import { KvStore, kvNamespace } from '../src/household/kv.ts';
import { randomToken } from '../src/lib/crypto.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { SingleDirectory } from '../src/tenancy.ts';
import { d1Shim } from './d1-shim.ts';

export const ORIGIN = 'http://localhost';
/** The household the test Worker serves (apps/self: `home`). */
export const HOME = 'home';

const homeStub = (): DurableObjectStub => bindings.HOUSEHOLD.get(bindings.HOUSEHOLD.idFromName(HOME));

/** The object that holds a household: any household id can be looked up the way the front does. */
export const objectOf = (householdId: string): DurableObjectStub => bindings.HOUSEHOLD.get(bindings.HOUSEHOLD.idFromName(householdId));

/** The RPC methods of a household object (household/do.ts), typed. */
export function householdRpc(householdId = HOME): HouseholdRpc {
  return objectOf(householdId) as unknown as HouseholdRpc;
}

/** Runs a function with a household object's own state (its storage): for tests that need the object's internals. */
export function inHousehold<T>(householdId: string, fn: (storage: DurableObjectStorage) => T | Promise<T>): Promise<T> {
  return runInDurableObject(objectOf(householdId), (_, state) => fn(state.storage));
}

const home = homeStub();

export interface TestEnv extends Cloudflare.Env {
  DB: D1Database;
  CACHE: KVNamespace;
}

/** The Worker's bindings as the home household's code sees them (see the header). */
export const env: TestEnv = {
  ...bindings,
  DB: d1Shim(home),
  CACHE: kvNamespace((op) => runInDurableObject(home, (_, state) => op(new KvStore(state.storage.sql)))),
  PHOTOS: scopedBucket(bindings.PHOTOS, HOME),
};

/** A request as the browser sends it: the same-origin Origin and a JSON content type on every non-GET. */
export function requestFor(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    if (!headers.has('origin')) headers.set('origin', ORIGIN);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  }
  return new Request(`${ORIGIN}${path}`, { redirect: 'manual', ...init, headers });
}

export function workerFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return exports.default.fetch(requestFor(path, init));
}

export const anonRequest = workerFetch;

/** Sends a path and init to the app: the Worker (`workerFetch`) or a household app with settings (`householdSend`). */
export type Sender = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * The home household's app run in this isolate with `overrides` as its environment: the same routes, db and stores as the
 * household object runs, without the front (its headers and host guard) or the object's wrapper. For tests that need settings
 * the test Worker does not have (production ENV and providers, Google configured). `exports.default` ignores an env argument,
 * so a test cannot hand settings to the Worker itself.
 */
export function householdFetch(overrides: Partial<Env> = {}): (request: Request) => Promise<Response> {
  const app = createHouseholdApp({
    db: getDb(env.DB),
    householdId: HOME,
    afterChange: async () => {},
    directory: new SingleDirectory(async () => null),
    lobby: lobbyOf(env),
    defaults: SELF_ENTITLEMENTS,
  });
  const scoped = { ...env, ...overrides } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  return async (request) => app.fetch(request, scoped, ctx);
}

/**
 * The front (the Worker's door: the sign-in pages, the Google, email and pairing endpoints, the operator routes) run in this
 * isolate with `overrides` as its environment, for the tests that need a sign-in provider or a mailer the test Worker lacks.
 */
export function frontFetch(overrides: Partial<HostEnv> = {}): (request: Request) => Promise<Response> {
  const front = createFront({ fixedHousehold: HOME, operatorSetup: true });
  const scoped = { ...env, ...overrides } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  return async (request) => front.fetch(request, scoped, ctx);
}

/** `householdFetch` taking a path and init, as `workerFetch` does. */
export function householdSend(overrides: Partial<Env> = {}): Sender {
  const handle = householdFetch(overrides);
  return (path, init = {}) => handle(requestFor(path, init));
}

/** The settings a production Worker runs with: production ENV and the real providers. Mocks and the fixed clock are refused outside ENV=local. */
export const PRODUCTION: Partial<Env> = {
  ENV: 'production',
  CALENDAR_PROVIDER: 'google',
  TASKS_PROVIDER: 'google',
  WEATHER_PROVIDER: 'open-meteo',
  IDENTITY_PROVIDER: 'google',
  RECIPE_EXTRACTOR: 'workers-ai',
  PAGE_FETCHER: 'fetch',
  CLOCK: 'system',
};

export interface SignedIn {
  cookie: string;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  get(path: string, init?: RequestInit): Promise<Response>;
  post(path: string, body?: unknown, init?: RequestInit): Promise<Response>;
  patch(path: string, body?: unknown, init?: RequestInit): Promise<Response>;
  put(path: string, body?: unknown, init?: RequestInit): Promise<Response>;
  del(path: string, init?: RequestInit): Promise<Response>;
  json<T = unknown>(res: Response): Promise<T>;
}

/** Request helpers that carry one session cookie (`name=value`), sent by `send` (the Worker unless told otherwise). */
export function requestsWith(cookie: string, send: Sender = workerFetch): SignedIn {
  const f = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    return send(path, { ...init, headers });
  };
  const withBody = (method: string) => (path: string, body?: unknown, init: RequestInit = {}) =>
    f(path, { ...init, method, body: body === undefined ? undefined : JSON.stringify(body) });
  return {
    cookie,
    fetch: f,
    get: (p, i) => f(p, i),
    post: withBody('POST'),
    patch: withBody('PATCH'),
    put: withBody('PUT'),
    del: (p, i) => f(p, { ...i, method: 'DELETE' }),
    json: <T>(r: Response) => r.json() as Promise<T>,
  };
}

/** Signs in through POST /api/auth/dev-signin and returns request helpers that carry the session cookie. */
export async function signedInRequest(memberId = 'morgan'): Promise<SignedIn> {
  const res = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: memberId }) });
  if (res.status !== 200) throw new Error(`dev-signin failed: ${res.status}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  return requestsWith(setCookie.split(';')[0]!);
}

/** The session cookie for a token on the home household, the way the app writes it: `session=<id>.<tag>.<token>`. */
export async function homeSessionCookie(token: string): Promise<string> {
  return `session=${await scopedCredential(HOME, token, bindings.SESSION_KEY)}`;
}

/**
 * A frame session (a wall screen: no member, device name only) inserted the way the pairing flow leaves it.
 * ENV is local in tests, so the cookie is named `session` (over http).
 */
export async function frameSignedIn(deviceName = 'Kitchen frame'): Promise<SignedIn> {
  const token = randomToken(32);
  const id = await hashToken(token, bindings.SESSION_KEY);
  const now = Date.now();
  await env.DB.prepare('insert into sessions (id, kind, member_id, device_name, created_at, last_seen_at, expires_at) values (?, ?, null, ?, ?, ?, ?)')
    .bind(id, 'frame', deviceName, now, now, now + 86_400_000)
    .run();
  return requestsWith(await homeSessionCookie(token));
}

/**
 * A phone session for a kid. Kids have no email, so dev sign-in refuses them; the row is inserted the way the pairing
 * flow leaves it (a phone session whose member is a kid: a frame for every permission).
 */
export async function kidSignedIn(memberId: string): Promise<SignedIn> {
  const token = randomToken(32);
  const id = await hashToken(token, bindings.SESSION_KEY);
  const now = Date.now();
  await env.DB.prepare('insert into sessions (id, kind, member_id, device_name, created_at, last_seen_at, expires_at) values (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, 'phone', memberId, 'Kid phone', now, now, now + 86_400_000)
    .run();
  return requestsWith(await homeSessionCookie(token));
}
