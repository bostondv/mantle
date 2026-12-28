/**
 * Demo households (demo/): made only by a host's createDemo call, filled with made-up content dated from today in the
 * visitor's time zone, closed to everything that reaches outside or leaves a way back in, and gone after they expire.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { CreateDemoResult } from '../src/demo/create.ts';
import { scopedCredential } from '../src/household/id.ts';
import { env, householdRpc, inHousehold, objectOf, requestsWith, workerFetch, type SignedIn } from './helpers.ts';
import { EXAMPLE_CONFIG, freshId, householdWithPrimary } from './household.ts';

const HOUR = 3_600_000;
const LINK = { label: 'Get your own', href: '/signup' };
const input = (over: Record<string, unknown> = {}) => ({ timezone: 'America/Toronto', expires_at: Date.now() + 24 * HOUR, link: LINK, ...over });

async function demo(over: Record<string, unknown> = {}): Promise<{ id: string; token: string; as: SignedIn; made: CreateDemoResult }> {
  const id = freshId();
  const made = await householdRpc(id).createDemo(input(over));
  if (!made.ok) throw new Error(`demo refused: ${made.error}`);
  const as = requestsWith(`session=${await scopedCredential(id, made.token, env.SESSION_KEY)}`);
  return { id, token: made.token, as, made };
}

const rows = <T>(id: string, sql: string): Promise<T[]> => inHousehold(id, (storage) => storage.sql.exec(sql).toArray() as T[]);

describe('making a demo', () => {
  it('fills a new household and signs in its main adult until the demo ends', async () => {
    const expires_at = Date.now() + 24 * HOUR;
    const { id, as, made } = await demo({ expires_at });
    expect(made).toMatchObject({ ok: true, member_id: 'morgan' });
    const household = await as.json<{ members: unknown[] }>(await as.get('/api/household'));
    expect(await as.json(await as.get('/api/auth/me'))).toMatchObject({ role: 'primary', demo: { expires_at, link: LINK } });
    // Google reads as not set up, so no screen offers it
    expect(await as.json(await as.get('/api/google/status'))).toMatchObject({ available: false });
    expect(household.members).toHaveLength(4);
    for (const table of ['calendar_events', 'chores', 'star_ledger', 'lists', 'list_items', 'recipes', 'meal_entries', 'notes']) {
      expect((await rows(id, `SELECT 1 FROM ${table}`)).length, table).toBeGreaterThan(0);
    }
    expect(await rows(id, 'SELECT 1 FROM recipes WHERE photo_key IS NOT NULL')).toEqual([]);
    expect(await rows(id, 'SELECT expires_at FROM sessions')).toEqual([{ expires_at }]);
    for (const path of ['/api/today', '/api/chores', '/api/lists', '/api/recipes', '/api/notes']) expect((await as.get(path)).status, path).toBe(200);
  });

  it('can be played with', async () => {
    const { as } = await demo();
    const res = await as.post('/api/calendar/events', { title: 'Park', start: '2026-10-13', end: '2026-10-14', all_day: true, member_ids: [] });
    expect(res.status).toBeLessThan(300);
  });

  it('never turns a household that exists into a demo, or makes a demo twice', async () => {
    const real = await householdWithPrimary();
    expect(await householdRpc(real.id).createDemo(input())).toEqual({ ok: false, error: 'already_set_up' });
    const as = requestsWith(real.cookie);
    expect(await as.json(await as.get('/api/auth/me'))).not.toHaveProperty('demo');
    expect(await rows(real.id, "SELECT 1 FROM _fd_meta WHERE key = 'demo'")).toEqual([]);
    const made = await demo();
    expect(await householdRpc(made.id).createDemo(input())).toEqual({ ok: false, error: 'already_set_up' });
    expect(await householdRpc(made.id).create(EXAMPLE_CONFIG)).toMatchObject({ ok: false });
  });

  it('refuses bad input', async () => {
    for (const bad of [{ timezone: 'Nowhere/City' }, { expires_at: Date.now() - 1 }, { link: { label: 'x', href: 'javascript:alert(1)' } }, { link: { label: 'x', href: '//evil.example' } }]) {
      expect(await householdRpc(freshId()).createDemo(input(bad))).toEqual({ ok: false, error: 'invalid' });
    }
  });

  // the local clock is fixed at Monday 2026-10-12 15:20 in Toronto: already Tuesday in Auckland
  it.each([
    ['America/Toronto', '2026-10-12'],
    ['Pacific/Auckland', '2026-10-13'],
  ])('dates the content from today in %s', async (timezone, today) => {
    const { id } = await demo({ timezone });
    expect(await rows(id, 'SELECT timezone FROM household_settings')).toEqual([{ timezone }]);
    expect((await rows(id, `SELECT 1 FROM meal_entries WHERE date = '${today}'`)).length).toBeGreaterThan(0);
    expect((await rows(id, `SELECT 1 FROM calendar_events WHERE substr(start, 1, 10) = '${today}'`)).length).toBeGreaterThan(0);
    expect((await rows(id, `SELECT 1 FROM completions WHERE date = '${today}'`)).length).toBeGreaterThan(0);
    expect(await rows(id, `SELECT 1 FROM completions WHERE date > '${today}'`)).toEqual([]);
  });
});

describe('what a demo refuses', () => {
  const refusals: [string, string, unknown?][] = [
    ['GET', '/api/google/start'],
    ['POST', '/api/google/disconnect', {}],
    ['POST', '/api/calendar/subscriptions', { url: 'https://example.com/a.ics' }],
    ['POST', '/api/import/url', { url: 'https://example.com' }],
    ['POST', '/api/import/photo', {}],
    ['GET', '/recipes/share-target?url=https://example.com'],
    ['POST', '/recipes/share-target', {}],
    ['POST', '/api/household/invites', { member_id: 'jamie' }],
    ['POST', '/api/push/subscribe', {}],
    ['POST', '/api/push/test', {}],
    ['GET', '/api/household/export'],
    // (starting a pairing is anonymous and names no household; approving one into a demo is what is refused)
    ['GET', '/api/auth/pair/preview?code=123456'],
    ['POST', '/api/auth/pair/approve', {}],
    ['POST', '/api/me/mcp-tokens', { name: 'x' }],
    ['POST', '/api/me/import-token', {}],
    ['PUT', '/api/me/chore-mirror', {}],
    ['POST', '/api/lists/groceries/syncs', {}],
    ['POST', '/api/drawings', {}],
    ['POST', '/api/recipes/photo', {}],
    ['POST', '/api/photos/albums/abc/upload', {}],
    ['GET', '/api/geocode?q=paris'],
    ['PATCH', '/api/household', { location: { name: 'Paris', lat: 48.85, lon: 2.35 } }],
    ['POST', '/api/household/members', { name: 'Sam', color: '#1FA36E', email: 'sam@example.com' }],
    ['PATCH', '/api/household/members/jamie', { email: 'other@example.com' }],
    ['PATCH', '/api/household/members/morgan', { email: 'other@example.com' }],
  ];

  it('refuses each of them with one error', async () => {
    const { as } = await demo();
    for (const [method, path, body] of refusals) {
      const res = await as.fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      expect([res.status, ((await res.json()) as { error?: string }).error], `${method} ${path}`).toEqual([403, 'demo_unavailable']);
    }
  });

  it('refuses assistants and the import inbox', async () => {
    const { id, token } = await demo();
    const credential = await scopedCredential(id, token, env.SESSION_KEY);
    for (const path of ['/mcp', '/api/import/inbox']) {
      const res = await workerFetch(path, { method: 'POST', headers: { authorization: `Bearer ${credential}` }, body: '{}' });
      expect(await res.json(), path).toMatchObject({ error: 'demo_unavailable' });
    }
  });

  it('gives no other way in, sends nothing and runs no job', async () => {
    const { id } = await demo();
    const rpc = householdRpc(id);
    expect(await rpc.createSession({ kind: 'phone', member_id: 'morgan', device_name: null, user_agent: null })).toBeNull();
    expect(await rpc.createSession({ kind: 'frame', member_id: null, device_name: 'x', user_agent: null })).toBeNull();
    expect(await rpc.memberByEmail('morgan@example.com')).toBeNull();
    expect(await rpc.signInMember('morgan')).toBeNull();
    expect(await rpc.signInMembers()).toEqual([]);
    expect(await rpc.oauthGrant({ member_id: 'morgan' } as never)).toBeNull();
    expect(await rpc.oauthRefresh({ token: 'x', client_id: 'x', scope: null })).toBeNull();
    expect(await rpc.acceptInvite({ member_id: 'jamie', email: 'x@example.com' } as never)).toMatchObject({ ok: false });
    expect(await rpc.importFile({ file: {} } as never)).toMatchObject({ ok: false });
    expect(await rpc.runJob('nightly')).toMatchObject({ skipped: 'demo', parts: [] });
  });
});

describe('when a demo ends', () => {
  it('does not slide its session', async () => {
    const expires_at = Date.now() + HOUR;
    const { id, as } = await demo({ expires_at });
    await inHousehold(id, (storage) => void storage.sql.exec('UPDATE sessions SET last_seen_at = 0'));
    const res = await as.get('/api/household');
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await rows(id, 'SELECT expires_at FROM sessions')).toEqual([{ expires_at }]);
  });

  it('refuses everything, then its alarm deletes it', async () => {
    const expires_at = Date.now() + 1500;
    const { id, as } = await demo({ expires_at });
    await new Promise((resolve) => setTimeout(resolve, expires_at - Date.now() + 50));
    for (const path of ['/api/household', '/api/today', '/']) expect((await as.get(path)).status, path).not.toBe(200);
    // the runtime may already have run the alarm itself
    await runDurableObjectAlarm(objectOf(id));
    expect((await as.get('/api/household')).status).toBe(410);
    expect(await householdRpc(id).createDemo(input())).toEqual({ ok: false, error: 'deleted' });
  });
});
