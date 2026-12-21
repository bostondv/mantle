// Deleting a household: only its primary may, the name must be typed, and afterwards the household answers nothing to anyone who
// holds its cookie. Its object is destroyed (its sign-in addresses are released, its photos go, its storage goes), its open
// invitations are revoked, and no other household notices.
import { runInDurableObject } from 'cloudflare:test';
import { env as bindings, exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeletedHouseholds } from '../src/front/deleted.ts';
import { scopedCredential } from '../src/household/id.ts';
import { householdPrefix } from '../src/household/photos.ts';
import { lobbyOf, type LobbyRpc } from '../src/lobby/rpc.ts';
import { EXAMPLE, EXAMPLE_CONFIG, freshId, householdWithPrimary, loadExampleHousehold } from './household.ts';
import { env, frameSignedIn, frontFetch, householdRpc, kidSignedIn, objectOf, requestFor, signedInRequest, workerFetch } from './helpers.ts';

/** POST /api/household/delete with the confirmation, as a browser sends it (`cookie` is the session cookie it holds, if any). */
const del = (cookie: string | undefined, confirm: unknown): Promise<Response> =>
  workerFetch('/api/household/delete', { method: 'POST', body: JSON.stringify({ confirm }), headers: cookie ? { cookie } : {} });

beforeEach(loadExampleHousehold);

describe('only the primary deletes the household', () => {
  it('an adult who is not the primary, a kid and a frame get 403, and the household is unchanged', async () => {
    const jamie = await signedInRequest('jamie');
    expect((await del(jamie.cookie, EXAMPLE.name)).status).toBe(403);
    expect((await del((await kidSignedIn('nora')).cookie, EXAMPLE.name)).status).toBe(403);
    expect((await del((await frameSignedIn()).cookie, EXAMPLE.name)).status).toBe(403);
    expect((await workerFetch('/api/household', { headers: { cookie: jamie.cookie } })).status).toBe(200);
  });

  it('no session gets no deletion', async () => {
    const res = await del(undefined, EXAMPLE.name);
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('a name that is not the household name, typed, gets 400 and nothing is deleted', async () => {
    const morgan = await signedInRequest('morgan');
    const res = await del(morgan.cookie, 'Not the name');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'confirm_mismatch' });
    expect((await workerFetch('/api/household', { headers: { cookie: morgan.cookie } })).status).toBe(200);
  });
});

describe('a deleted household answers nothing', () => {
  it('the primary deletes it: 200, the caller\'s session cookie ends, and every later request fails closed', async () => {
    const { id, cookie } = await householdWithPrimary();
    const deleted = await del(cookie, EXAMPLE_CONFIG.name);
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    expect(deleted.headers.get('set-cookie')).toMatch(/^session=;/);
    expect(deleted.headers.get('x-fd-destroy')).toBeNull(); // the marker is the front's, never the client's

    const later = await workerFetch('/api/household', { headers: { cookie } });
    expect(later.status).toBe(410);
    expect(await later.json()).toMatchObject({ error: 'household_deleted' });
    expect(await householdRpc(id).status()).toEqual({ householdId: id, setUp: false, available: false });
  });

  it('leaves another household alone: its members, its session and its photos', async () => {
    const gone = await householdWithPrimary();
    const kept = await householdWithPrimary();
    await bindings.PHOTOS.put(`${householdPrefix(gone.id)}display/a.webp`, 'a');
    await bindings.PHOTOS.put(`${householdPrefix(kept.id)}display/b.webp`, 'b');

    expect((await del(gone.cookie, EXAMPLE_CONFIG.name)).status).toBe(200);

    expect((await workerFetch('/api/household', { headers: { cookie: kept.cookie } })).status).toBe(200);
    expect(await householdRpc(kept.id).status()).toEqual({ householdId: kept.id, setUp: true, available: true });
    expect((await bindings.PHOTOS.list({ prefix: householdPrefix(gone.id) })).objects).toEqual([]);
    expect((await bindings.PHOTOS.list({ prefix: householdPrefix(kept.id) })).objects.map((o) => o.key)).toEqual([
      `${householdPrefix(kept.id)}display/b.webp`,
    ]);
  });

  it('revokes the invitations still open for it, so none of them can make a member of it', async () => {
    const { id, cookie } = await householdWithPrimary();
    const now = Date.now();
    const lobby = lobbyOf(env);
    await lobby.inviteCreate({
      id: 'inv-jamie',
      household_id: id,
      member_id: 'jamie',
      new_member: false,
      name: null,
      color: null,
      family_name: EXAMPLE.name,
      inviter_name: 'Morgan',
      created_at: now,
      expires_at: now + 86_400_000,
      token_hash: 'hash-jamie',
      created_by: 'morgan',
    });
    expect(await lobby.inviteList(id, now)).toHaveLength(1);

    expect((await del(cookie, EXAMPLE_CONFIG.name)).status).toBe(200);
    expect(await lobby.inviteList(id, now)).toEqual([]);
  });
});

/** A POST whose body is a stream nobody reads: `onCancel` runs when the body is cancelled, as a refused request's is. */
function postWithBody(path: string, headers: Record<string, string>, onCancel: () => void): Request {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"name":"Groceries"}'));
    },
    cancel() {
      onCancel();
    },
  });
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'application/json', ...headers },
    body,
  });
}

describe('a tombstone keeps a deleted household deleted', () => {
  it('the lobby keeps a tombstone for that household alone, and keeping it again is harmless', async () => {
    const { id } = await householdWithPrimary();
    expect(await lobbyOf(env).isTombstoned(id)).toBe(false);
    await householdRpc(id).destroy();
    expect(await lobbyOf(env).isTombstoned(id)).toBe(true);
    expect(await lobbyOf(env).isTombstoned(freshId())).toBe(false);
    await lobbyOf(env).tombstone(id, Date.now());
    expect(await lobbyOf(env).isTombstoned(id)).toBe(true);
  });

  it('the object refuses a POST with a stale cookie and cancels the body it never read', async () => {
    const { id, cookie } = await householdWithPrimary();
    await householdRpc(id).destroy();
    let cancelled = false;
    const req = postWithBody('/api/lists', { cookie, 'x-fd-household': id }, () => {
      cancelled = true;
    });
    // the object itself, in this isolate: its answer and the request's body are both visible here
    const res = await runInDurableObject(objectOf(id), (instance) =>
      (instance as unknown as { fetch(request: Request): Promise<Response> }).fetch(req),
    );
    expect(res.status).toBe(410);
    expect(cancelled).toBe(true);
  });

  it('the front answers a stale cookie 410 once its household is deleted, drops the cookie, and cancels the unread body', async () => {
    // one front in this isolate: the deletion marks it, and the body never leaves it, so the cancel is seen here at once
    const { cookie } = await householdWithPrimary();
    const front = frontFetch();
    const deletion = await front(requestFor('/api/household/delete', { method: 'POST', body: JSON.stringify({ confirm: EXAMPLE_CONFIG.name }), headers: { cookie } }));
    expect(deletion.status).toBe(200);
    let cancelled = false;
    const res = await front(
      postWithBody('/api/lists', { cookie }, () => {
        cancelled = true;
      }),
    );
    expect(res.status).toBe(410);
    expect(res.headers.get('set-cookie')).toMatch(/^session=;/);
    expect(cancelled).toBe(true);
  });

  it('the front answers 410 for a deletion another isolate made: the lobby knows it', async () => {
    const { id, cookie } = await householdWithPrimary();
    await householdRpc(id).destroy(); // not through the front, so this front has not marked it
    expect((await workerFetch('/api/household', { headers: { cookie } })).status).toBe(410);
  });

  it('a stale cookie for a household that was never set up is refused 503, and its body is cancelled end to end', async () => {
    const cookie = `session=${await scopedCredential(freshId(), 'a'.repeat(43), env.SESSION_KEY)}`;
    let cancelled = false;
    const res = await exports.default.fetch(
      postWithBody('/api/lists', { cookie }, () => {
        cancelled = true;
      }),
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'household_not_set_up' });
    await vi.waitFor(() => expect(cancelled).toBe(true));
  });

  it('the front remembers a deletion for good, and asks a live household again after 30 seconds', async () => {
    const cache = new DeletedHouseholds();
    let deleted = false;
    const isTombstoned = vi.fn(async () => deleted);
    const lobby = { isTombstoned } as unknown as LobbyRpc;
    expect(await cache.check(lobby, 'a', 0)).toBe(false);
    expect(await cache.check(lobby, 'a', 29_999)).toBe(false);
    expect(isTombstoned).toHaveBeenCalledTimes(1);
    expect(await cache.check(lobby, 'a', 30_000)).toBe(false);
    expect(isTombstoned).toHaveBeenCalledTimes(2);
    deleted = true;
    expect(await cache.check(lobby, 'a', 60_000)).toBe(true);
    deleted = false; // a later answer does not undo a deletion
    expect(await cache.check(lobby, 'a', 999_999)).toBe(true);
    expect(isTombstoned).toHaveBeenCalledTimes(3);
  });
});
