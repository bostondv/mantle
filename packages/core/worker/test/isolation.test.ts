/**
 * Two households through the real front, each with its own session. Nothing of one shows in the other's reads, and nothing
 * of one can be changed with the other's ids. The reads are every GET route of the household app, enumerated from the app
 * itself (a route added later is covered without a change here); the writes are the routes that take an id.
 */
import { describe, expect, it } from 'vitest';
import { exports, env as bindings } from 'cloudflare:workers';
import { hashToken } from '../src/auth/session.ts';
import { getDb } from '../src/db/index.ts';
import { encryptToken } from '../src/google/crypto.ts';
import { saveAccount } from '../src/google/store.ts';
import { createHouseholdApp } from '../src/household/app.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { SingleDirectory } from '../src/tenancy.ts';
import { scopedCredential } from '../src/household/id.ts';
import { KvStore, kvNamespace } from '../src/household/kv.ts';
import { scopedBucket } from '../src/household/photos.ts';
import { randomToken } from '../src/lib/crypto.ts';
import { env, inHousehold, householdRpc, ORIGIN, requestFor, requestsWith, type SignedIn } from './helpers.ts';

const LOCATION = { name: 'Toronto', lat: 43.6532, lon: -79.3832 };
const SETUP_A = {
  name: 'Quinn house',
  timezone: 'America/Toronto',
  location: LOCATION,
  members: [{ name: 'Quinn', email: 'quinn@example.com' }, { name: 'Rory', email: 'rory@example.com' }, { name: 'Pip', kid: true }],
};
const SETUP_B = {
  name: 'Sam house',
  timezone: 'America/Toronto',
  location: LOCATION,
  members: [{ name: 'Sam', email: 'sam@example.com' }, { name: 'Tess', email: 'tess@example.com' }, { name: 'Ozzie', kid: true }],
};
/** A photo key in the shape the upload writes (16 hex, then the extension); its bytes are seeded straight into A's prefix. */
const PHOTO_KEY = 'a1b2c3d4e5f60718.jpg';
const PHOTO_BYTES = 'QUINN-PIXELS';
const RANGE = '?from=2026-10-01&to=2026-10-31';
const MEAL = '/api/meals/2026-10-15/dinner';
/** A star-enabled kid: the stars routes only take a kid, so A's star row is hers. */
const STAR_KID = 'pip';
/** A 1x1 PNG, the smallest image the drawing upload accepts. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (ch) => ch.charCodeAt(0));

/** Query strings for the GET routes that refuse a request without one (the enumeration asks them with a valid one). */
const QUERY: Record<string, string> = {
  '/api/calendar/events': RANGE,
  '/api/lists/due': RANGE,
  '/api/meals': RANGE,
  '/api/geocode': '?q=Toronto',
};

/**
 * A fresh household id per test: the Durable Object storage is not reset between tests in a file, so a fixed id would be
 * already set up by the second test. Valid ids are 16 characters of a-z and 2-7 (household/id.ts).
 */
function newHouseholdId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => alphabet[byte % 32]).join('');
}

interface Ids {
  list: string;
  chore: string;
  event: string;
  recipe: string;
  draft: string;
  note: string;
  drawing: string;
  reward: string;
  album: string;
  device: string;
  grocery: string;
  importToken: string;
}

interface Seeded {
  householdId: string;
  cookie: string;
  ids: Ids;
  /** Strings only A holds (titles, names, emails, ids, the import token, the photo bytes): none may appear in anything B is shown. */
  markers: string[];
}

const kvOf = (householdId: string) => kvNamespace((op) => inHousehold(householdId, (s) => op(new KvStore(s.sql))));

/** A phone session for a member, written the way the sign-in leaves it. Returns the Cookie header value. */
async function sessionFor(householdId: string, memberId: string, deviceName: string): Promise<string> {
  const token = randomToken(32);
  const id = await hashToken(token, bindings.SESSION_KEY);
  const now = Date.now();
  await inHousehold(householdId, (s) => {
    s.sql.exec(
      'INSERT INTO sessions (id, kind, member_id, device_name, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      'phone',
      memberId,
      deviceName,
      now,
      now,
      now + 86_400_000,
    );
  });
  return `session=${await scopedCredential(householdId, token, bindings.SESSION_KEY)}`;
}

/** A multipart upload. requestFor would send JSON, so the upload is built directly. */
function upload(cookie: string, path: string, form: FormData): Promise<Response> {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { cookie, origin: ORIGIN }, body: form }));
}

async function text(res: Response): Promise<string> {
  return new TextDecoder().decode(await res.arrayBuffer());
}

/** Creates household A and seeds one row in each area through A's own session, so every area has something to leak. */
async function seedA(householdId: string): Promise<Seeded> {
  const created = await householdRpc(householdId).create(SETUP_A);
  if (!created.ok) throw new Error(`set-up refused: ${JSON.stringify(created)}`);
  const cookie = await sessionFor(householdId, 'quinn', 'QUINN tablet');
  const quinn = requestsWith(cookie);
  const ok = async (res: Response): Promise<Response> => {
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return res;
  };

  const list = await (await ok(await quinn.post('/api/lists', { title: 'QUINN-LIST', kind: 'todo' }))).json<{ id: string }>();
  await ok(await quinn.post(`/api/lists/${list.id}/items`, { title: 'QUINN-ITEM' }));
  const chore = (await (await ok(await quinn.post('/api/chores', { title: 'QUINN-CHORE', type: 'chore', up_for_grabs: true }))).json<{ chore: { id: string } }>()).chore;
  const event = await (await ok(await quinn.post('/api/calendar/events', { title: 'QUINN-EVENT', all_day: true, start: '2026-10-15', end: '2026-10-16', member_ids: [] }))).json<{ id: string }>();
  const recipe = await (await ok(await quinn.post('/api/recipes', { title: 'QUINN-RECIPE' }))).json<{ id: string }>();
  await ok(await quinn.put(MEAL, { recipe_id: recipe.id }));
  const draft = await (await ok(await quinn.post('/api/drafts', { draft: { title: 'QUINN-DRAFT' } }))).json<{ id: string }>();
  await ok(await quinn.post('/api/groceries/add', { lines: [{ title: 'QUINN-GROCERY', for: [] }] }));
  await ok(await quinn.put('/api/pantry', { items: ['QUINN-PANTRY'] }));
  const note = (await (await ok(await quinn.post('/api/notes', { title: 'QUINN-NOTE', body: 'QUINN-NOTE-BODY' }))).json<{ note: { id: string } }>()).note;
  const form = new FormData();
  form.set('image', new File([PNG], 'quinn.png', { type: 'image/png' }));
  form.set('thumb', new File([PNG], 'quinn-thumb.png', { type: 'image/png' }));
  form.set('width', '1');
  form.set('height', '1');
  const drawing = (await (await ok(await upload(cookie, '/api/drawings', form))).json<{ drawing: { id: string } }>()).drawing;
  const reward = (await (await ok(await quinn.post('/api/rewards', { name: 'QUINN-REWARD', cost: 5 }))).json<{ reward: { id: string } }>()).reward;
  await ok(await quinn.post('/api/stars', { profile_id: STAR_KID, delta: 3, reason: 'manual' }));
  const album = (await (await ok(await quinn.post('/api/photos/albums', { name: 'QUINN-ALBUM' }))).json<{ album: { id: string } }>()).album;
  await scopedBucket(bindings.PHOTOS, householdId).put(`display/${PHOTO_KEY}`, PHOTO_BYTES);
  const devices = await (await ok(await quinn.get('/api/devices'))).json<{ devices: { id: string; device_name: string }[] }>();
  const device = devices.devices.find((d) => d.device_name === 'QUINN tablet');
  if (!device) throw new Error('A’s own device is not listed');
  await saveAccount(kvOf(householdId), 'quinn', {
    email: 'quinn-family@example.com',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/tasks'],
    refresh: await encryptToken('refresh-quinn', bindings.SESSION_KEY),
    connected_at: 1,
  });
  const importToken = (await (await ok(await quinn.post('/api/me/import-token'))).json<{ token: string }>()).token;

  const ids: Ids = {
    list: list.id,
    chore: chore.id,
    event: event.id,
    recipe: recipe.id,
    draft: draft.id,
    note: note.id,
    drawing: drawing.id,
    reward: reward.id,
    album: album.id,
    device: device.id,
    grocery: created.groceryListId,
    importToken,
  };
  for (const [name, value] of Object.entries(ids)) {
    if (typeof value !== 'string' || value === '') throw new Error(`seeding gave no ${name}`);
  }
  // the pantry stores its items lower-cased, so its marker is the lower-cased title
  const markers = ['QUINN', 'Quinn', 'quinn-pantry', 'quinn@example.com', 'rory@example.com', 'quinn-family@example.com', PHOTO_BYTES, ...Object.values(ids)];
  return { householdId, cookie, ids, markers };
}

/** Household A (seeded) and household B (a fresh household with its own adult session). */
async function twoHouseholds(): Promise<{ a: Seeded; b: { householdId: string; cookie: string } }> {
  const a = await seedA(newHouseholdId());
  const householdId = newHouseholdId();
  const createdB = await householdRpc(householdId).create(SETUP_B);
  if (!createdB.ok) throw new Error(`set-up refused: ${JSON.stringify(createdB)}`);
  const cookie = await sessionFor(householdId, 'sam', 'Sam tablet');
  return { a, b: { householdId, cookie } };
}

/**
 * A GET route pattern filled with A's ids, so B is asked for A's rows by name. The param is matched on the area (the first
 * segment after /api) or its name; a route with no id of A's gets 'x', which is no row in either household.
 */
function fill(pattern: string, ids: Ids): string {
  const area = pattern.split('/')[2] ?? '';
  const own: Record<string, string> = {
    lists: ids.list,
    chores: ids.chore,
    calendar: ids.event,
    recipes: ids.recipe,
    drafts: ids.draft,
    notes: ids.note,
    drawings: ids.drawing,
    rewards: ids.reward,
    photos: ids.album,
    devices: ids.device,
    stars: STAR_KID,
  };
  return pattern.replace(/\/:([A-Za-z_]+)\??/g, (_, name: string) => {
    if (name === 'date') return '/2026-10-15';
    if (name === 'meal') return '/dinner';
    if (name === 'kind') return '/display';
    if (name === 'key') return `/${PHOTO_KEY}`;
    return `/${own[area] ?? 'x'}`;
  });
}

/** Every GET route of the household app that has a concrete path (wildcard routes are static assets). */
function getRoutes(householdId: string) {
  const app = createHouseholdApp({
    db: getDb(env.DB),
    householdId,
    afterChange: async () => {},
    directory: new SingleDirectory(async () => null),
    lobby: lobbyOf(env),
    defaults: SELF_ENTITLEMENTS,
  });
  return app.routes.filter((r) => r.method === 'GET' && !r.path.includes('*'));
}

describe('two households', () => {
  it('A sees each seeded area through its own session (the markers exist before B is asked)', async () => {
    const { a } = await twoHouseholds();
    const quinn = requestsWith(a.cookie);
    const reads: [string, string][] = [
      ['/api/lists', 'QUINN-LIST'],
      [`/api/chores/${a.ids.chore}`, 'QUINN-CHORE'],
      [`/api/calendar/events${RANGE}`, 'QUINN-EVENT'],
      ['/api/recipes', 'QUINN-RECIPE'],
      [`/api/meals${RANGE}`, a.ids.recipe],
      ['/api/drafts', 'QUINN-DRAFT'],
      [`/api/lists/${a.ids.grocery}`, 'QUINN-GROCERY'],
      ['/api/pantry', 'quinn-pantry'],
      ['/api/notes', 'QUINN-NOTE'],
      ['/api/drawings', a.ids.drawing],
      ['/api/rewards', 'QUINN-REWARD'],
      [`/api/stars/${STAR_KID}/history`, '"delta":3'],
      ['/api/photos/albums', 'QUINN-ALBUM'],
      [`/api/photos/file/display/${PHOTO_KEY}`, PHOTO_BYTES],
      ['/api/devices', 'QUINN tablet'],
      ['/api/household', 'Quinn house'],
      ['/api/google/status', 'quinn-family@example.com'],
      ['/api/me/import-token', '"exists":true'],
    ];
    for (const [path, marker] of reads) expect(await text(await quinn.get(path)), path).toContain(marker);
  });

  it('reads: every GET route of the household app, asked by B, shows none of A’s rows', async () => {
    const { a, b } = await twoHouseholds();
    const routes = getRoutes(b.householdId);
    expect(routes.length).toBeGreaterThan(20);

    let asked = 0;
    for (const route of routes) {
      const path = fill(route.path, a.ids) + (QUERY[route.path] ?? '');
      const res = await exports.default.fetch(requestFor(path, { headers: { cookie: b.cookie } }));
      const body = await text(res);
      // no unhandled error (a 501 is a route's own answer, e.g. the Google connect stub in local mode)
      expect(res.status, `GET ${path}`).not.toBe(500);
      for (const marker of a.markers) expect(body.includes(marker), `GET ${route.path} shows ${marker}`).toBe(false);
      asked++;
    }
    expect(asked).toBeGreaterThan(20);
  });

  it('reads: B’s own household is what B is shown', async () => {
    const { a, b } = await twoHouseholds();
    const res = await requestsWith(b.cookie).get('/api/household');
    expect(res.status).toBe(200);
    const body = await text(res);
    expect(body).toContain('Sam house');
    for (const marker of a.markers) expect(body.includes(marker), marker).toBe(false);
  });

  it('writes: B cannot change or remove A’s rows with A’s ids, and A’s rows are as they were', async () => {
    const { a, b } = await twoHouseholds();
    const bob: SignedIn = requestsWith(b.cookie);
    const { ids } = a;
    const attempts: [string, () => Promise<Response>][] = [
      ['PATCH /api/lists/:id', () => bob.patch(`/api/lists/${ids.list}`, { title: 'SAM-HIJACK' })],
      ['POST /api/lists/:id/items', () => bob.post(`/api/lists/${ids.list}/items`, { title: 'SAM-HIJACK' })],
      ['DELETE /api/lists/:id', () => bob.del(`/api/lists/${ids.list}`)],
      ['PATCH /api/chores/:id', () => bob.patch(`/api/chores/${ids.chore}`, { title: 'SAM-HIJACK' })],
      ['DELETE /api/chores/:id', () => bob.del(`/api/chores/${ids.chore}`)],
      ['PATCH /api/recipes/:id', () => bob.patch(`/api/recipes/${ids.recipe}`, { title: 'SAM-HIJACK' })],
      ['DELETE /api/recipes/:id', () => bob.del(`/api/recipes/${ids.recipe}`)],
      ['PUT /api/meals (A’s recipe)', () => bob.put(MEAL, { recipe_id: ids.recipe })],
      ['PATCH /api/drafts/:id', () => bob.patch(`/api/drafts/${ids.draft}`, { draft: { title: 'SAM-HIJACK' } })],
      ['DELETE /api/drafts/:id', () => bob.del(`/api/drafts/${ids.draft}`)],
      ['PATCH /api/notes/:id', () => bob.patch(`/api/notes/${ids.note}`, { title: 'SAM-HIJACK' })],
      ['DELETE /api/notes/:id', () => bob.del(`/api/notes/${ids.note}`)],
      ['DELETE /api/drawings/:id', () => bob.del(`/api/drawings/${ids.drawing}`)],
      ['PATCH /api/rewards/:id', () => bob.patch(`/api/rewards/${ids.reward}`, { name: 'SAM-HIJACK' })],
      ['DELETE /api/rewards/:id', () => bob.del(`/api/rewards/${ids.reward}`)],
      ['DELETE /api/photos/albums/:id', () => bob.del(`/api/photos/albums/${ids.album}`)],
      ['DELETE /api/devices/:id', () => bob.del(`/api/devices/${ids.device}`)],
      ['POST /api/stars (A’s kid)', () => bob.post('/api/stars', { profile_id: STAR_KID, delta: 5, reason: 'manual' })],
      ['PATCH /api/household/members/:id (A’s member)', () => bob.patch('/api/household/members/quinn', { name: 'SAM-HIJACK' })],
    ];
    for (const [label, send] of attempts) {
      const res = await send();
      expect(res.status, label).toBeGreaterThanOrEqual(400);
      expect(res.status, label).toBeLessThan(500);
    }

    const quinn = requestsWith(a.cookie);
    const checks: [string, string][] = [
      ['/api/lists', 'QUINN-LIST'],
      [`/api/chores/${ids.chore}`, 'QUINN-CHORE'],
      ['/api/recipes', 'QUINN-RECIPE'],
      ['/api/notes', 'QUINN-NOTE'],
      ['/api/rewards', 'QUINN-REWARD'],
      ['/api/drafts', 'QUINN-DRAFT'],
      ['/api/devices', 'QUINN tablet'],
      ['/api/household', 'Quinn house'],
    ];
    for (const [path, marker] of checks) {
      const body = await text(await quinn.get(path));
      expect(body, path).toContain(marker);
      expect(body, path).not.toContain('SAM-HIJACK');
    }
  });

  it('the scan is not vacuous: the same routes, asked as A, show A’s rows', async () => {
    const { a } = await twoHouseholds();
    let showing = 0;
    for (const route of getRoutes(a.householdId)) {
      const body = await text(await exports.default.fetch(requestFor(fill(route.path, a.ids) + (QUERY[route.path] ?? ''), { headers: { cookie: a.cookie } })));
      if (a.markers.some((marker) => body.includes(marker))) showing++;
    }
    expect(showing).toBeGreaterThanOrEqual(10);
  });

  it('a session cookie with another household’s id in place of its own is refused, both ways', async () => {
    const { a, b } = await twoHouseholds();
    const aAsB = a.cookie.replace(`session=${a.householdId}.`, `session=${b.householdId}.`);
    const bAsA = b.cookie.replace(`session=${b.householdId}.`, `session=${a.householdId}.`);
    expect(aAsB).not.toBe(a.cookie);
    expect(bAsA).not.toBe(b.cookie);
    expect((await requestsWith(aAsB).get('/api/household')).status).toBe(401);
    expect((await requestsWith(bAsA).get('/api/household')).status).toBe(401);
    expect((await requestsWith(a.cookie).get('/api/household')).status).toBe(200);
  });
});
