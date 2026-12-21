import { beforeEach, describe, expect, it } from 'vitest';
import type { MeResponse } from '@fd/shared';
import type { Env } from '../src/env.ts';
import { createFront } from '../src/front/app.ts';
import { MEMBER_COLOURS } from '../src/household/create.ts';
import type { Directory, Placement } from '../src/tenancy.ts';
import { env, HOME, kidSignedIn, requestFor, type SignedIn, signedInRequest, workerFetch } from './helpers.ts';
import { cookieOf, freshIp, lobbyExec, mailFor, resetAuthTables, type Send } from './auth-util.ts';

beforeEach(resetAuthTables);

const DAY = 86_400_000;

type Listed = { id: string; member_id: string; new_member: boolean; name: string | null };

const invite = (as: SignedIn, body: unknown) => as.post('/api/household/invites', body);
const listed = async (as: SignedIn): Promise<Listed[]> => (await as.json<{ invites: Listed[] }>(await as.get('/api/household/invites'))).invites;
const tokenOf = (url: string) => new URL(url).searchParams.get('t')!;
const joinPage = (token: string) => workerFetch(`/join?t=${token}`, { headers: { accept: 'text/html' } });

/** An invitation for a new adult, made by an adult. Returns its token, its listing id and the member id it reserves. */
async function newAdultInvite(as: SignedIn, name: string) {
  const res = await invite(as, { name, color: MEMBER_COLOURS[0] });
  expect(res.status).toBe(201);
  const { url } = (await res.json()) as { url: string };
  const row = (await listed(as)).find((i) => i.name === name)!;
  return { token: tokenOf(url), id: row.id, memberId: row.member_id };
}

/** Asks for a sign-in code to the address from a browser holding `cookie`; returns that browser's cookie afterwards. */
async function askCode(send: Send, address: string, cookie: string): Promise<string> {
  const res = await send('/api/auth/email/start', { method: 'POST', body: JSON.stringify({ email: address }), headers: { cookie, 'cf-connecting-ip': freshIp() } });
  return [cookie, cookieOf(res, 'signin')].filter(Boolean).join('; ');
}

async function verifyCode(send: Send, address: string, cookie: string): Promise<Response> {
  const { code } = await mailFor(address);
  return send('/api/auth/email/verify', { method: 'POST', body: JSON.stringify({ code }), headers: { cookie, 'cf-connecting-ip': freshIp() } });
}

/** A directory the test sets: the addresses it knows, and the addresses another family holds. */
class FixedDirectory implements Directory {
  constructor(
    private readonly known: Record<string, Placement> = {},
    private readonly taken: string[] = [],
  ) {}
  async lookup(email: string): Promise<Placement | null> {
    return this.known[email] ?? null;
  }
  async claim(email: string): Promise<'ok' | 'taken'> {
    return this.taken.includes(email) ? 'taken' : 'ok';
  }
  async release(): Promise<void> {}
  async releaseAll(): Promise<void> {}
}

/** The front, as self-hosted runs it (fixed household), with this directory. */
function frontWith(directory: Directory): Send {
  const front = createFront({ fixedHousehold: HOME, operatorSetup: true, directory });
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  return async (path, init) => front.fetch(requestFor(path, init), env as unknown as Env, ctx);
}

describe('an adult invites a family member', () => {
  it('creates a link good for seven days, shown once; the list shows no token', async () => {
    const morgan = await signedInRequest('morgan');
    const res = await invite(morgan, { name: 'Robin Lists', color: MEMBER_COLOURS[1] });
    expect(res.status).toBe(201);
    const { url, expires_at } = (await res.json()) as { url: string; expires_at: number };
    expect(url).toMatch(/\/join\?t=[0-9a-f]{64}$/);
    expect(expires_at - Date.now()).toBeGreaterThan(7 * DAY - 60_000);
    expect(expires_at - Date.now()).toBeLessThanOrEqual(7 * DAY);
    const body = await (await morgan.get('/api/household/invites')).text();
    expect(body).not.toContain(tokenOf(url));
    expect(body).not.toMatch(/[0-9a-f]{64}/);
    expect((await listed(morgan)).find((i) => i.name === 'Robin Lists')).toMatchObject({ new_member: true, name: 'Robin Lists' });
  });

  it('only an adult invites: a kid is refused, and an invitation for a member needs one without an address', async () => {
    const morgan = await signedInRequest('morgan');
    const kid = await kidSignedIn('nora');
    expect((await invite(kid, { name: 'Robin Kid', color: MEMBER_COLOURS[0] })).status).toBe(403);
    expect((await invite(morgan, { member_id: 'nora' })).status).toBe(400);
    expect((await invite(morgan, { member_id: 'jamie' })).status).toBe(409);
    expect(await (await invite(morgan, { member_id: 'jamie' })).json()).toMatchObject({ error: 'has_email' });
    expect((await invite(morgan, { member_id: 'ghost' })).status).toBe(404);
    expect((await invite(morgan, {})).status).toBe(400);
    expect((await invite(morgan, { member_id: 'nora', name: 'Robin', color: MEMBER_COLOURS[0] })).status).toBe(400);
  });

  it('lists the open invitations, and a revoked one is ended at once; a second revoke finds nothing', async () => {
    const morgan = await signedInRequest('morgan');
    const { token, id } = await newAdultInvite(morgan, 'Robin Revoked');
    expect((await morgan.del(`/api/household/invites/${id}`)).status).toBe(200);
    expect((await joinPage(token)).status).toBe(404);
    expect((await morgan.del(`/api/household/invites/${id}`)).status).toBe(404);
  });
});

describe('accepting an invitation', () => {
  it('an invited adult signs in with the address they confirm, as the new member; the invitation is used up', async () => {
    const morgan = await signedInRequest('morgan');
    const { token, memberId } = await newAdultInvite(morgan, 'Robin Accepts');
    const join = await joinPage(token);
    expect(join.status).toBe(200);
    expect(await join.text()).toContain('Robin Accepts');
    const address = 'robin.accepts@example.com';
    const cookie = await askCode(workerFetch, address, cookieOf(join, 'invite')!);
    const res = await verifyCode(workerFetch, address, cookie);
    expect(res.status).toBe(200);
    const session = cookieOf(res, 'session')!;
    const me = (await (await workerFetch('/api/auth/me', { headers: { cookie: session } })).json()) as MeResponse;
    expect(me).toMatchObject({ kind: 'phone', member_id: memberId });
    expect((await joinPage(token)).status).toBe(404);
  });

  it('a link already used is no longer offered: a second address that held the cookie is refused', async () => {
    const morgan = await signedInRequest('morgan');
    const { token } = await newAdultInvite(morgan, 'Robin Shared');
    const first = cookieOf(await joinPage(token), 'invite')!;
    const second = cookieOf(await joinPage(token), 'invite')!;
    const a = await askCode(workerFetch, 'robin.one@example.com', first);
    expect((await verifyCode(workerFetch, 'robin.one@example.com', a)).status).toBe(200);
    const b = await askCode(workerFetch, 'robin.two@example.com', second);
    const refused = await verifyCode(workerFetch, 'robin.two@example.com', b);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'not_allowed' });
  });

  it('an expired invitation is not offered', async () => {
    const morgan = await signedInRequest('morgan');
    const { token, id } = await newAdultInvite(morgan, 'Robin Late');
    await lobbyExec('UPDATE invites SET expires_at = ? WHERE id = ?', Date.now() - 1, id);
    const page = await joinPage(token);
    expect(page.status).toBe(404);
    expect(await page.text()).toContain('has ended');
  });

  it('an address another family holds refuses the invitation, and the invitation stays open', async () => {
    const morgan = await signedInRequest('morgan');
    const { token } = await newAdultInvite(morgan, 'Robin Elsewhere');
    const address = 'robin.elsewhere@example.com';
    const elsewhere = frontWith(new FixedDirectory({ [address]: { household_id: 'demo2', member_id: 'someone' } }));
    const cookie = await askCode(elsewhere, address, cookieOf(await joinPage(token), 'invite')!);
    const res = await verifyCode(elsewhere, address, cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'other_family' });
    expect((await joinPage(token)).status).toBe(200);
  });

  it('an address another family takes at the last step refuses the invitation too, and the invitation stays open', async () => {
    const morgan = await signedInRequest('morgan');
    const { token } = await newAdultInvite(morgan, 'Robin Raced');
    const address = 'robin.raced@example.com';
    const raced = frontWith(new FixedDirectory({}, [address]));
    const cookie = await askCode(raced, address, cookieOf(await joinPage(token), 'invite')!);
    const res = await verifyCode(raced, address, cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'other_family' });
    expect((await joinPage(token)).status).toBe(200);
  });

  it('an address already in this family signs in as that member, and the invitation stays open', async () => {
    const morgan = await signedInRequest('morgan');
    const { token } = await newAdultInvite(morgan, 'Robin Again');
    const address = 'jamie@example.com';
    const front = frontWith(new FixedDirectory({ [address]: { household_id: HOME, member_id: 'jamie' } }));
    const cookie = await askCode(front, address, cookieOf(await joinPage(token), 'invite')!);
    const res = await verifyCode(front, address, cookie);
    expect(res.status).toBe(200);
    const me = (await (await workerFetch('/api/auth/me', { headers: { cookie: cookieOf(res, 'session')! } })).json()) as MeResponse;
    expect(me).toMatchObject({ kind: 'phone', member_id: 'jamie' });
    expect((await joinPage(token)).status).toBe(200);
  });
});

describe('the join page', () => {
  it('a bad link is a 404 page, not a sign-in', async () => {
    const page = await workerFetch('/join?t=' + '0'.repeat(64), { headers: { accept: 'text/html' } });
    expect(page.status).toBe(404);
    expect(page.headers.get('set-cookie') ?? '').not.toContain('invite=');
  });
});
