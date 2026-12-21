import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../src/db/index.ts';
import { createHouseholdApp } from '../src/household/app.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { MEMBER_COLOURS } from '../src/household/create.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { slugFor } from '../src/routes/household.ts';
import type { Directory, Placement } from '../src/tenancy.ts';
import type { Env } from '../src/env.ts';
import { env, HOME, requestFor, signedInRequest, workerFetch } from './helpers.ts';
import { resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);

/** Records the directory's claims and releases; `taken` are the addresses another family holds. */
class Recording implements Directory {
  readonly calls: string[] = [];
  constructor(private readonly taken: string[] = []) {}
  async lookup(_email: string): Promise<Placement | null> {
    return null;
  }
  async claim(email: string, householdId: string, memberId: string): Promise<'ok' | 'taken'> {
    this.calls.push(`claim ${email} ${householdId} ${memberId}`);
    return this.taken.includes(email) ? 'taken' : 'ok';
  }
  async release(email: string, householdId: string): Promise<void> {
    this.calls.push(`release ${email} ${householdId}`);
  }
  async releaseAll(): Promise<void> {}
}

/** The household app with this directory. A single-household Worker never says 'taken', so the conflicts need this. */
function householdWith(directory: Directory): (request: Request) => Promise<Response> {
  const app = createHouseholdApp({ db: getDb(env.DB), householdId: HOME, afterChange: async () => {}, directory, lobby: lobbyOf(env), defaults: SELF_ENTITLEMENTS });
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  return async (request) => app.fetch(request, env as unknown as Env, ctx);
}

describe('an email address belongs to one family at a time', () => {
  it('a new member with an address another family holds is refused with 409 email_in_use, and nothing is written', async () => {
    const morgan = await signedInRequest('morgan');
    const directory = new Recording(['taken@example.com']);
    const send = householdWith(directory);
    const res = await send(
      requestFor('/api/household/members', {
        method: 'POST',
        headers: { cookie: morgan.cookie },
        body: JSON.stringify({ name: 'Taken Person', color: MEMBER_COLOURS[3], email: 'taken@example.com' }),
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'email_in_use' });
    expect(directory.calls.some((c) => c.startsWith('claim taken@example.com home '))).toBe(true);
    expect(JSON.stringify(await (await morgan.get('/api/household')).json())).not.toContain('Taken Person');
  });

  it('changing a member address claims the new one and frees the old; an address another family holds is refused', async () => {
    const morgan = await signedInRequest('morgan');
    const directory = new Recording(['taken@example.com']);
    const send = householdWith(directory);
    const patch = (body: unknown) =>
      send(requestFor('/api/household/members/jamie', { method: 'PATCH', headers: { cookie: morgan.cookie }, body: JSON.stringify(body) }));

    const refused = await patch({ email: 'taken@example.com' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'email_in_use' });
    expect(directory.calls.some((c) => c.startsWith('release '))).toBe(false);

    const moved = await patch({ email: 'jamie.moved@example.com' });
    expect(moved.status).toBe(200);
    expect(directory.calls).toContain('claim jamie.moved@example.com home jamie');
    expect(directory.calls).toContain('release jamie@example.com home');
  });

  it('archiving a member frees their address', async () => {
    const morgan = await signedInRequest('morgan');
    const directory = new Recording();
    const send = householdWith(directory);
    const made = await send(
      requestFor('/api/household/members', {
        method: 'POST',
        headers: { cookie: morgan.cookie },
        body: JSON.stringify({ name: 'Temp Adult', color: MEMBER_COLOURS[4], email: 'temp.adult@example.com' }),
      }),
    );
    expect(made.status).toBe(201);
    const id = slugFor('Temp Adult', new Set(['morgan', 'jamie', 'nora', 'felix']));
    const res = await send(requestFor(`/api/household/members/${id}`, { method: 'DELETE', headers: { cookie: morgan.cookie } }));
    expect(res.status).toBe(200);
    expect(directory.calls).toContain(`release temp.adult@example.com ${HOME}`);
  });
});

describe('leaving the family', () => {
  it('the primary member cannot leave until another adult is primary', async () => {
    const morgan = await signedInRequest('morgan');
    const res = await morgan.post('/api/household/leave', {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'transfer_first' });
    expect((await workerFetch('/api/auth/me', { headers: { cookie: morgan.cookie } })).status).toBe(200);
  });

  it('a non-primary adult leaves: 200, their address is freed, and their sessions end', async () => {
    const jamie = await signedInRequest('jamie');
    const directory = new Recording();
    const send = householdWith(directory);
    const res = await send(requestFor('/api/household/leave', { method: 'POST', headers: { cookie: jamie.cookie }, body: '{}' }));
    expect(res.status).toBe(200);
    expect(directory.calls.some((c) => c.startsWith('release ') && c.endsWith(` ${HOME}`))).toBe(true);
    expect((await workerFetch('/api/auth/me', { headers: { cookie: jamie.cookie } })).status).toBe(401);
  });
});
