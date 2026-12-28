/**
 * The host's notices (push/notice.ts): a household object made with a category, as a host's entry makes one. The test Worker
 * itself (apps/self) declares none.
 */
import { runInDurableObject } from 'cloudflare:test';
import { env as bindings } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { PushPrefsResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import type { Env, HostEnv } from '../src/env.ts';
import { openDb } from '../src/household/db.ts';
import { makeHouseholdDO, type HouseholdRpc } from '../src/household/do.ts';
import { HOUSEHOLD_HEADER } from '../src/household/id.ts';
import { KvStore } from '../src/household/kv.ts';
import { sendNotice, TEST_PUSHES_KEY, type NoticeCategory, type RecordedTestPush, type SendNoticeResult } from '../src/push/index.ts';
import { env, frameSignedIn, householdRpc, kidSignedIn, objectOf, requestFor, requestsWith, signedInRequest, HOME, type SignedIn } from './helpers.ts';
import { EXAMPLE_CONFIG, freshId, householdWithPrimary } from './household.ts';

const { pushDevices, pushPrefs } = schema;
const CATEGORY: NoticeCategory = { id: 'account', title: 'Account notices', help: 'About your account', audience: 'primary' };
const HELP = { title: 'A secret title', body: 'A secret body', path: '/settings/data' };
const notice = (key: string, over: Record<string, unknown> = {}) => ({ member_id: 'morgan', idempotency_key: key, ...HELP, ...over });

/** Calls a household object as a host that declared `category` would have made it. */
function hosted<T>(id: string, category: NoticeCategory, fn: (obj: HouseholdRpc & { fetch(r: Request): Promise<Response> }) => Promise<T>): Promise<T> {
  const Hosted = makeHouseholdDO({ defaultEntitlements: SELF_ENTITLEMENTS, noticeCategory: category });
  return runInDurableObject(objectOf(id), async (_, state) => {
    const obj = new Hosted(state, bindings as unknown as HostEnv);
    await state.blockConcurrencyWhile(async () => {});
    return fn(obj as never);
  });
}

/** The request is built, and the answer read, inside the object: a body stream cannot cross into it or out. */
function signedInTo(id: string, category: NoticeCategory, cookie: string): SignedIn {
  return requestsWith(cookie, (path, init) =>
    hosted(id, category, async (obj) => {
      const request = requestFor(path, init);
      request.headers.set(HOUSEHOLD_HEADER, id);
      const res = await obj.fetch(request);
      return new Response(await res.arrayBuffer(), res);
    }),
  );
}

async function household(category = CATEGORY) {
  const { id, cookie } = await householdWithPrimary();
  const morgan = signedInTo(id, category, cookie);
  const send = (input: unknown) => hosted(id, category, (obj) => obj.sendNotice(input));
  const preference = (memberId: string) => hosted(id, category, (obj) => obj.noticePreference(memberId));
  const prefs = async () => morgan.json<PushPrefsResponse>(await morgan.get('/api/push/prefs'));
  const register = async () => expect((await morgan.post('/api/push/register', { platform: 'ios', token: 'notice-ios-token-01' })).status).toBe(200);
  const pushes = () =>
    runInDurableObject(objectOf(id), (_, state) => {
      const value = new KvStore(state.storage.sql).get(TEST_PUSHES_KEY);
      return typeof value === 'string' ? (JSON.parse(value) as RecordedTestPush[]) : [];
    });
  return { id, morgan, send, preference, prefs, register, pushes };
}

describe('the preference', () => {
  it('defaults to both, also for a member with saved push settings, and is saved on its own', async () => {
    const h = await household();
    expect((await h.prefs()).notice).toEqual({ id: 'account', title: 'Account notices', help: 'About your account', channel: 'both' });
    await h.morgan.patch('/api/push/prefs', { chores: false });
    expect((await h.prefs()).notice?.channel).toBe('both');
    for (const channel of ['push', 'email', 'both']) {
      const res = await h.morgan.patch('/api/push/prefs', { notice: channel });
      expect(await res.json()).toMatchObject({ notice: { channel }, chores: false, calendar: true });
      expect(await h.preference('morgan')).toEqual({ ok: true, channel });
    }
    expect((await h.morgan.patch('/api/push/prefs', { notice: 'fax' })).status).toBe(400);
  });

  it('is the column default for a row saved before it existed', async () => {
    const db = getDb(env.DB);
    await env.DB.prepare('INSERT INTO push_prefs (member_id, updated_at) VALUES (?, 0)').bind('jamie').run();
    expect((await db.select().from(pushPrefs).where(eq(pushPrefs.member_id, 'jamie')).get())?.notice_channel).toBe('both');
  });
});

describe('sending', () => {
  it.each([
    ['both', true],
    ['push', true],
    ['email', false],
  ])('with %s chosen pushes: %s', async (channel, pushed) => {
    const h = await household();
    await h.register();
    await h.morgan.patch('/api/push/prefs', { notice: channel });
    expect(await h.send(notice('k'))).toEqual({ ok: true, channel, pushed });
    expect(await h.pushes()).toHaveLength(pushed ? 1 : 0);
  });

  it('ignores the alert switches, and the preference leaves them alone', async () => {
    const h = await household();
    await h.register();
    await h.morgan.patch('/api/push/prefs', { calendar: false, chores: false, meals: false, lists: false });
    expect(await h.send(notice('k'))).toMatchObject({ pushed: true });
    expect(await h.pushes()).toMatchObject([{ category: 'account', ...HELP }]);
  });

  it('skips push quietly with no device, or with "Allow notifications" off', async () => {
    const h = await household();
    expect(await h.send(notice('none'))).toEqual({ ok: true, channel: 'both', pushed: false });
    await h.register();
    await h.morgan.patch('/api/push/prefs', { enabled: false });
    expect(await h.send(notice('off'))).toEqual({ ok: true, channel: 'both', pushed: false });
    expect(await h.pushes()).toEqual([]);
  });

  it('pushes once for a repeated key, also when the two arrive together', async () => {
    const h = await household();
    await h.register();
    const together = await hosted(h.id, CATEGORY, (obj) => Promise.all([obj.sendNotice(notice('k')), obj.sendNotice(notice('k'))]));
    const later = await h.send(notice('k'));
    for (const res of [...together, later]) expect(res).toEqual({ ok: true, channel: 'both', pushed: true });
    expect(await h.pushes()).toHaveLength(1);
  });

  it('refuses a path outside the app and other bad input', async () => {
    const h = await household();
    for (const path of ['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', 'settings']) {
      expect(await h.send(notice('k', { path })), path).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await h.send(notice('', {}))).toEqual({ ok: false, error: 'invalid' });
  });
});

describe('the senders', () => {
  /** sendNotice itself, over the home household, with settings the test Worker does not have. */
  async function direct(overrides: Partial<Env>, key: string, fetchImpl?: typeof fetch): Promise<SendNoticeResult> {
    return runInDurableObject(objectOf(HOME), (_, state) =>
      sendNotice(
        { env: { ...(env as unknown as Env), ...overrides }, db: openDb(state.storage), kv: new KvStore(state.storage.sql), inFlight: new Map() },
        CATEGORY,
        EXAMPLE_CONFIG,
        notice(key),
        { fetchImpl },
      ),
    );
  }

  it('answers not pushed when push is not configured', async () => {
    await (await signedInRequest('morgan')).post('/api/push/register', { platform: 'ios', token: 'unconfigured-token-01' });
    expect(await direct({ ENV: 'production' }, 'unconfigured')).toEqual({ ok: true, channel: 'both', pushed: false });
  });

  it('prunes a dead token and still counts the device that accepted', async () => {
    const db = getDb(env.DB);
    await db.delete(pushDevices);
    const morgan = await signedInRequest('morgan');
    for (const token of ['dead-token-0000001', 'live-token-0000002', 'broken-token-000003']) await morgan.post('/api/push/register', { platform: 'ios', token });
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer);
    const apns = {
      APNS_KEY_ID: 'KEY',
      APNS_TEAM_ID: 'TEAM',
      APNS_BUNDLE_ID: 'app.example',
      APNS_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`,
    };
    const res = await direct(apns, 'dead', async (url) => {
      if (String(url).includes('broken')) throw new TypeError('network');
      return String(url).includes('dead') ? new Response(JSON.stringify({ reason: 'Unregistered' }), { status: 410 }) : new Response('');
    });
    expect(res).toEqual({ ok: true, channel: 'both', pushed: true });
    expect((await db.select().from(pushDevices).all()).map((d) => d.token).sort()).toEqual(['broken-token-000003', 'live-token-0000002']);
  });
});

describe('who it is for', () => {
  it('is the primary adult only, or every adult', async () => {
    const primaryOnly = await household();
    expect(await primaryOnly.preference('jamie')).toEqual({ ok: false, error: 'not_a_recipient' });
    expect(await primaryOnly.send(notice('k', { member_id: 'jamie' }))).toEqual({ ok: false, error: 'not_a_recipient' });
    const everyAdult = await household({ ...CATEGORY, audience: 'adults' });
    expect(await everyAdult.preference('jamie')).toEqual({ ok: true, channel: 'both' });
    const kid = EXAMPLE_CONFIG.members.find((m) => m.kid)!.id;
    for (const who of [kid, 'nobody']) expect(await everyAdult.preference(who)).toEqual({ ok: false, error: 'not_a_recipient' });
  });

  it('is shown and set only by those it names', async () => {
    // the home household's sessions, against its object made with a category
    const via = (session: SignedIn) => signedInTo(HOME, CATEGORY, session.cookie);
    for (const session of [await signedInRequest('jamie'), await kidSignedIn(EXAMPLE_CONFIG.members.find((m) => m.kid)!.id)]) {
      const as = via(session);
      expect(await as.json(await as.get('/api/push/prefs'))).not.toHaveProperty('notice');
      expect((await as.patch('/api/push/prefs', { notice: 'email' })).status).toBe(403);
    }
    expect((await via(await frameSignedIn()).get('/api/push/prefs')).status).toBe(403);
  });

  it('is nobody in a demo', async () => {
    const id = freshId();
    await householdRpc(id).createDemo({ timezone: 'America/Toronto', expires_at: Date.now() + 3_600_000, link: { label: 'x', href: '/signup' } });
    expect(await hosted(id, CATEGORY, (obj) => obj.sendNotice(notice('k')))).toEqual({ ok: false, error: 'not_a_recipient' });
    expect(await hosted(id, CATEGORY, (obj) => obj.noticePreference('morgan'))).toEqual({ ok: false, error: 'not_a_recipient' });
  });
});

describe('with no category declared', () => {
  it('changes nothing in the API and sends nothing', async () => {
    const morgan = await signedInRequest('morgan');
    expect(await morgan.json(await morgan.get('/api/push/prefs'))).not.toHaveProperty('notice');
    const res = await morgan.patch('/api/push/prefs', { notice: 'email' });
    expect([res.status, await res.json()]).toEqual([400, { error: 'invalid_request', message: 'nothing to change' }]);
    expect(await householdRpc().sendNotice(notice('k'))).toEqual({ ok: false, error: 'no_category' });
    expect(await householdRpc().noticePreference('morgan')).toEqual({ ok: false, error: 'no_category' });
  });
});
