import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { PushPrefsResponse, PushRegisterResponse, PushUnregisterResponse } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { purgeExpiredSessions, revokeSession } from '../src/auth/session.ts';
import type { Env } from '../src/env.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import type { KvStore } from '../src/household/kv.ts';
import { fromBase64Url } from '../src/lib/crypto.ts';
import { setFixedNowOverride } from '../src/providers/mock-misc.ts';
import {
  apnsConfigured,
  createApnsJwt,
  createFcmAssertion,
  evaluatePushTriggers,
  fcmConfigured,
  resetApnsJwtCache,
  resetFcmTokenCache,
  sendApnsPush,
  sendFcmPush,
  sendPushToHousehold,
  sendPushToMember,
  TEST_PUSHES_KEY,
  type RecordedTestPush,
} from '../src/push/index.ts';
import { anonRequest, env, frameSignedIn, HOME, householdRpc, signedInRequest } from './helpers.ts';

const { mockCalendarEvents, pushDevices, pushPrefs, chores, choreProfiles, mealEntries, recipes } = schema;

function arrayBufferToPem(buf: ArrayBuffer, label: string): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/(.{64})/g, '$1\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----`;
}

async function generateEphemeralP256(): Promise<{ privatePem: string; publicKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
  return { privatePem: arrayBufferToPem(pkcs8, 'PRIVATE KEY'), publicKey: pair.publicKey };
}

async function generateEphemeralRsa(): Promise<{ privatePem: string; publicKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
  return { privatePem: arrayBufferToPem(pkcs8, 'PRIVATE KEY'), publicKey: pair.publicKey };
}

function memoryKv(): KvStore {
  const store = new Map<string, { value: string; expiresAt: number | null }>();
  return {
    get(key: string) {
      const row = store.get(key);
      if (!row) return null;
      if (row.expiresAt !== null && row.expiresAt <= Date.now()) {
        store.delete(key);
        return null;
      }
      return row.value;
    },
    put(key: string, value: string, expiresAt: number | null) {
      store.set(key, { value, expiresAt });
    },
    delete(key: string) {
      store.delete(key);
    },
    list() {
      return { keys: [...store.keys()].map((name) => ({ name })), list_complete: true };
    },
    purgeExpired() {
      return 0;
    },
  } as unknown as KvStore;
}

const decodeJsonPart = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part))) as Record<string, unknown>;

describe('push routes (register, unregister, prefs)', () => {
  beforeEach(async () => {
    const db = getDb(env.DB);
    await db.delete(pushDevices);
    await db.delete(pushPrefs);
    await env.CACHE.delete(TEST_PUSHES_KEY);
    setFixedNowOverride(null);
    resetApnsJwtCache();
    resetFcmTokenCache();
  });

  it('rejects unauthenticated requests with 401 and frame sessions with 403', async () => {
    expect((await anonRequest('/api/push/prefs')).status).toBe(401);
    const frame = await frameSignedIn('Wall frame');
    expect((await frame.get('/api/push/prefs')).status).toBe(403);
    expect(
      (await frame.post('/api/push/register', { platform: 'ios', token: 'a'.repeat(32) })).status,
    ).toBe(403);
  });

  it('validates register, unregister, and prefs payloads', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.post('/api/push/register', { platform: 'blackberry', token: 'a'.repeat(32) })).status).toBe(400);
    expect((await as.post('/api/push/register', { platform: 'ios', token: 'short' })).status).toBe(400);
    expect((await as.patch('/api/push/prefs', {})).status).toBe(400);
  });

  it('upserts, reassigns, counts, and removes registered devices scoped to owner', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    const token = 'ios-device-token-' + '1'.repeat(24);

    const r1 = await morgan.post('/api/push/register', { platform: 'ios', token, device_name: 'Morgan iPhone' });
    expect(r1.status).toBe(200);
    const b1 = await morgan.json<PushRegisterResponse>(r1);
    expect(b1.ok).toBe(true);
    expect(b1.device_count).toBe(1);

    // Re-registering the same token updates in place without duplicating.
    const r2 = await morgan.post('/api/push/register', { platform: 'ios', token, device_name: 'Morgan iPhone 16' });
    expect(r2.status).toBe(200);
    const b2 = await morgan.json<PushRegisterResponse>(r2);
    expect(b2.id).toBe(b1.id);
    expect(b2.device_count).toBe(1);

    // Another member cannot delete Morgan's device token.
    const wrongDel = await jamie.fetch('/api/push/register', {
      method: 'DELETE',
      body: JSON.stringify({ token }),
    });
    expect(wrongDel.status).toBe(200);
    expect((await jamie.json<PushUnregisterResponse>(wrongDel)).removed).toBe(false);

    // Reassigning the same token to Jamie moves ownership cleanly.
    const reassign = await jamie.post('/api/push/register', { platform: 'ios', token });
    expect((await jamie.json<PushRegisterResponse>(reassign)).device_count).toBe(1);
    const morganPrefs = await morgan.json<PushPrefsResponse>(await morgan.get('/api/push/prefs'));
    expect(morganPrefs.device_count).toBe(0);

    // Owner deletes their device token.
    const del = await jamie.fetch('/api/push/register', {
      method: 'DELETE',
      body: JSON.stringify({ token }),
    });
    const delBody = await jamie.json<PushUnregisterResponse>(del);
    expect(delBody.removed).toBe(true);
    expect(delBody.device_count).toBe(0);
  });

  it('returns default prefs and persists partial updates', async () => {
    const as = await signedInRequest('morgan');
    const initial = await as.json<PushPrefsResponse>(await as.get('/api/push/prefs'));
    expect(initial).toEqual({
      enabled: true,
      calendar: true,
      chores: true,
      meals: true,
      lists: false,
      device_count: 0,
      configured: false,
    });

    const updated = await as.json<PushPrefsResponse>(
      await as.patch('/api/push/prefs', { chores: false, lists: true }),
    );
    expect(updated).toEqual({
      enabled: true,
      calendar: true,
      chores: false,
      meals: true,
      lists: true,
      device_count: 0,
      configured: false,
    });

    const reread = await as.json<PushPrefsResponse>(await as.get('/api/push/prefs'));
    expect(reread.chores).toBe(false);
    expect(reread.lists).toBe(true);
  });
});

describe('APNs & FCM WebCrypto senders', () => {
  beforeEach(() => {
    resetApnsJwtCache();
    resetFcmTokenCache();
  });

  it('generates a verifiable ES256 APNs JWT, caches it, formats payload, and detects invalid tokens', async () => {
    const { privatePem, publicKey } = await generateEphemeralP256();
    const apnsEnv = {
      APNS_KEY_ID: 'KEY1234567',
      APNS_TEAM_ID: 'TEAM123456',
      APNS_PRIVATE_KEY: privatePem,
      APNS_BUNDLE_ID: 'app.mantle.mobile',
      APNS_SANDBOX: 'true',
    };
    expect(apnsConfigured(apnsEnv)).toBe(true);
    expect(apnsConfigured({ ...apnsEnv, APNS_KEY_ID: undefined })).toBe(false);

    const now = 1_760_000_000_000;
    const jwt1 = await createApnsJwt(apnsEnv, now);
    const jwt2 = await createApnsJwt(apnsEnv, now + 10 * 60_000);
    expect(jwt2).toBe(jwt1); // cached for 45 min

    const [h, p, s] = jwt1.split('.') as [string, string, string];
    expect(decodeJsonPart(h)).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    expect(decodeJsonPart(p)).toEqual({ iss: 'TEAM123456', iat: Math.floor(now / 1000) });

    const validSig = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      fromBase64Url(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(validSig).toBe(true);

    // Captures request shape against sandbox URL
    let seenUrl = '';
    let seenHeaders: Headers | null = null;
    let seenBody: Record<string, unknown> | null = null;
    const okRes = await sendApnsPush(
      apnsEnv,
      'apns-tok-123',
      { title: 'Leave soon', body: 'Soccer in 15 min', path: '/calendar/day' },
      {
        now,
        fetchImpl: async (url, init) => {
          seenUrl = String(url);
          seenHeaders = new Headers(init?.headers);
          seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response('', { status: 200 });
        },
      },
    );
    expect(okRes).toEqual({ ok: true, status: 200, invalidToken: false });
    expect(seenUrl).toBe('https://api.sandbox.push.apple.com/3/device/apns-tok-123');
    expect(seenHeaders!.get('apns-topic')).toBe('app.mantle.mobile');
    expect(seenHeaders!.get('apns-push-type')).toBe('alert');
    expect(seenHeaders!.get('authorization')).toBe(`bearer ${jwt1}`);
    expect(seenBody).toEqual({
      aps: { alert: { title: 'Leave soon', body: 'Soccer in 15 min' }, sound: 'default' },
      path: '/calendar/day',
    });

    // Detects 410 / Unregistered / BadDeviceToken as invalidToken
    const goneRes = await sendApnsPush(
      { ...apnsEnv, APNS_SANDBOX: 'false' },
      'apns-tok-old',
      { title: 't', body: 'b', path: '/' },
      {
        now,
        fetchImpl: async (url) => {
          expect(String(url)).toBe('https://api.push.apple.com/3/device/apns-tok-old');
          return new Response(JSON.stringify({ reason: 'Unregistered' }), { status: 410 });
        },
      },
    );
    expect(goneRes).toEqual({ ok: false, status: 410, invalidToken: true, reason: 'Unregistered' });

    const badRes = await sendApnsPush(
      apnsEnv,
      'apns-tok-bad',
      { title: 't', body: 'b', path: '/' },
      {
        now,
        fetchImpl: async () => new Response(JSON.stringify({ reason: 'BadDeviceToken' }), { status: 400 }),
      },
    );
    expect(badRes).toEqual({ ok: false, status: 400, invalidToken: true, reason: 'BadDeviceToken' });
  });

  it('generates a verifiable RS256 FCM assertion, caches OAuth token, formats message, and detects invalid tokens', async () => {
    const { privatePem, publicKey } = await generateEphemeralRsa();
    const fcmEnv = {
      FCM_PROJECT_ID: 'mantle-test',
      FCM_CLIENT_EMAIL: 'push@example.test',
      FCM_PRIVATE_KEY: privatePem,
    };
    expect(fcmConfigured(fcmEnv)).toBe(true);
    expect(fcmConfigured({ ...fcmEnv, FCM_PROJECT_ID: undefined })).toBe(false);

    const now = 1_760_000_000_000;
    const assertion = await createFcmAssertion(fcmEnv, now);
    const [h, p, s] = assertion.split('.') as [string, string, string];
    expect(decodeJsonPart(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(decodeJsonPart(p)).toEqual({
      iss: 'push@example.test',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 3600,
    });
    const validSig = await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      publicKey,
      fromBase64Url(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(validSig).toBe(true);

    let tokenCalls = 0;
    const seenMessages: Array<{ url: string; auth: string | null; body: unknown }> = [];
    const mockFetch: typeof fetch = async (url, init) => {
      const u = String(url);
      if (u === 'https://oauth2.googleapis.com/token') {
        tokenCalls++;
        expect(String(init?.body)).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer');
        return new Response(JSON.stringify({ access_token: 'fcm-access-xyz' }), { status: 200 });
      }
      const headers = new Headers(init?.headers);
      seenMessages.push({
        url: u,
        auth: headers.get('authorization'),
        body: JSON.parse(String(init?.body)),
      });
      if (seenMessages.length === 2) {
        return new Response(
          JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }),
          { status: 404 },
        );
      }
      if (seenMessages.length === 3) {
        return new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT' } }), { status: 400 });
      }
      return new Response(JSON.stringify({ name: 'projects/mantle-test/messages/1' }), { status: 200 });
    };

    const r1 = await sendFcmPush(
      fcmEnv,
      'fcm-tok-1',
      { title: 'Dinner prep', body: 'Marinate chicken', path: '/recipes/r1' },
      { now, fetchImpl: mockFetch },
    );
    expect(r1).toEqual({ ok: true, status: 200, invalidToken: false });
    expect(seenMessages[0]!.url).toBe('https://fcm.googleapis.com/v1/projects/mantle-test/messages:send');
    expect(seenMessages[0]!.auth).toBe('Bearer fcm-access-xyz');
    expect(seenMessages[0]!.body).toEqual({
      message: {
        token: 'fcm-tok-1',
        notification: { title: 'Dinner prep', body: 'Marinate chicken' },
        data: { path: '/recipes/r1' },
        android: { priority: 'HIGH', notification: { sound: 'default' } },
      },
    });

    const r2 = await sendFcmPush(fcmEnv, 'fcm-tok-stale', { title: 't', body: 'b', path: '/' }, { now, fetchImpl: mockFetch });
    expect(r2).toEqual({ ok: false, status: 404, invalidToken: true, errorCode: 'UNREGISTERED' });

    const r3 = await sendFcmPush(fcmEnv, 'fcm-tok-bad', { title: 't', body: 'b', path: '/' }, { now, fetchImpl: mockFetch });
    expect(r3).toEqual({ ok: false, status: 400, invalidToken: true, errorCode: 'INVALID_ARGUMENT' });

    // OAuth token was cached across all 3 pushes
    expect(tokenCalls).toBe(1);
  });
});

describe('sendPushToMember, pruning, and trigger deduplication', () => {
  beforeEach(async () => {
    const db = getDb(env.DB);
    await db.delete(pushDevices);
    await db.delete(pushPrefs);
    await env.CACHE.delete(TEST_PUSHES_KEY);
    setFixedNowOverride(null);
    resetApnsJwtCache();
    resetFcmTokenCache();
  });

  it('respects preferences and records unconfigured local deliveries in test:pushes KV', async () => {
    const db = getDb(env.DB);
    const as = await signedInRequest('morgan');
    await as.post('/api/push/register', { platform: 'ios', token: 'local-ios-token-0001' });

    const scoped = env as unknown as Env;
    const sent = await sendPushToMember(scoped, db, 'morgan', 'calendar', {
      title: 'Practice',
      body: 'Starts in 10 min',
      path: '/calendar/day',
    });
    expect(sent).toEqual({ sent: 1, pruned: 0 });

    const recorded = await env.CACHE.get<RecordedTestPush[]>(TEST_PUSHES_KEY, 'json');
    expect(recorded).toHaveLength(1);
    expect(recorded![0]!.title).toBe('Practice');
    expect(recorded![0]!.category).toBe('calendar');

    // Disabled category is skipped
    await as.patch('/api/push/prefs', { calendar: false });
    const skipped = await sendPushToMember(scoped, db, 'morgan', 'calendar', {
      title: 'Skipped',
      body: 'Should not send',
      path: '/calendar/day',
    });
    expect(skipped).toEqual({ sent: 0, pruned: 0, skipped: 'prefs' });

    // Master disabled skips everything
    await as.patch('/api/push/prefs', { enabled: false, meals: true });
    const masterOff = await sendPushToHousehold(scoped, db, 'meals', {
      title: 'Off',
      body: 'Should not send',
      path: '/meals',
    });
    expect(masterOff).toEqual({ sent: 0, pruned: 0 });
  });

  it('prunes permanently invalid APNs and FCM tokens from push_devices', async () => {
    const db = getDb(env.DB);
    const apnsKey = await generateEphemeralP256();
    const fcmKey = await generateEphemeralRsa();
    const morgan = await signedInRequest('morgan');

    await morgan.post('/api/push/register', { platform: 'ios', token: 'ios-stale-token-0001' });
    await morgan.post('/api/push/register', { platform: 'ios', token: 'ios-valid-token-0002' });
    await morgan.post('/api/push/register', { platform: 'android', token: 'fcm-stale-token-0003' });

    const configuredEnv = {
      ...(env as unknown as Env),
      APNS_KEY_ID: 'APNSKEY1',
      APNS_TEAM_ID: 'APNSTEAM1',
      APNS_PRIVATE_KEY: apnsKey.privatePem,
      APNS_BUNDLE_ID: 'app.mantle.mobile',
      APNS_SANDBOX: 'true',
      FCM_PROJECT_ID: 'mantle-proj',
      FCM_CLIENT_EMAIL: 'svc@example.test',
      FCM_PRIVATE_KEY: fcmKey.privatePem,
    };

    const res = await sendPushToMember(
      configuredEnv,
      db,
      'morgan',
      'chores',
      { title: 'Chores', body: '2 left', path: '/chores' },
      {
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes('ios-stale-token-0001')) {
            return new Response(JSON.stringify({ reason: 'Unregistered' }), { status: 410 });
          }
          if (u.includes('ios-valid-token-0002')) {
            return new Response('', { status: 200 });
          }
          if (u === 'https://oauth2.googleapis.com/token') {
            return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
          }
          return new Response(
            JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }),
            { status: 404 },
          );
        },
      },
    );

    expect(res).toEqual({ sent: 1, pruned: 2 });
    const remaining = await db.select().from(pushDevices).where(eq(pushDevices.member_id, 'morgan')).all();
    expect(remaining.map((r) => r.token)).toEqual(['ios-valid-token-0002']);
  });

  it('fires calendar, meal prep, and evening chore triggers once and deduplicates repeat runs', async () => {
    const db = getDb(env.DB);
    const morgan = await signedInRequest('morgan');
    await morgan.post('/api/push/register', { platform: 'ios', token: 'trigger-ios-token-01' });

    // Mon 2026-10-12 18:10 EDT (UTC-4) -> evening chore window, 15 min before 18:25 event
    const nowIso = '2026-10-12T18:10:00-04:00';
    const nowMs = Date.parse(nowIso);
    setFixedNowOverride(nowMs);

    await db.insert(mockCalendarEvents).values({
      id: 'ev-push-soon',
      calendar_id: 'mock-family',
      title: 'Band practice',
      start: '2026-10-12T18:25:00-04:00',
      end: '2026-10-12T19:25:00-04:00',
      all_day: false,
      member_ids: ['morgan'],
      location: 'High School',
      updated_at: nowMs,
    });
    await db.insert(mockCalendarEvents).values({
      id: 'ev-push-later',
      calendar_id: 'mock-family',
      title: 'Too far out',
      start: '2026-10-12T20:00:00-04:00',
      end: '2026-10-12T21:00:00-04:00',
      all_day: false,
      member_ids: ['morgan'],
      updated_at: nowMs,
    });

    await db.insert(recipes).values({
      id: 'rec-push-test',
      title: 'Citrus Chicken',
      heads_up: [{ text: 'Marinate chicken overnight', kind: 'marinate', lead_minutes: 1320 }],
      created_at: nowMs,
      updated_at: nowMs,
    });
    await db.insert(mealEntries).values({
      id: 'me-push-test',
      date: '2026-10-13',
      meal: 'dinner',
      recipe_id: 'rec-push-test',
    });

    await db.insert(chores).values({
      id: 'ch-push-test',
      title: 'Take out bins',
      type: 'chore',
      up_for_grabs: false,
      start_date: '2026-10-12',
      stars: 0,
    });
    await db.insert(choreProfiles).values({ chore_id: 'ch-push-test', profile_id: 'morgan' });

    const kv = memoryKv();
    const ctx = { db, env: env as unknown as Env, kv, now: () => Date.now(), plan: SELF_ENTITLEMENTS };

    const first = await evaluatePushTriggers(ctx);
    expect(first.calendar).toBe(1);
    expect(first.meals).toBe(1);
    expect(first.chores).toBe(1);

    // Second run within TTL is fully deduplicated
    const second = await evaluatePushTriggers(ctx);
    expect(second).toEqual({ calendar: 0, meals: 0, chores: 0 });

    const recorded = await env.CACHE.get<RecordedTestPush[]>(TEST_PUSHES_KEY, 'json');
    expect(recorded).toHaveLength(3);
    expect(recorded!.map((r) => r.category).sort()).toEqual(['calendar', 'chores', 'meals']);

    // Verify the trigger is wired into runSync via runParts
    const report = await householdRpc(HOME).runJob('sync');
    const pushPart = report.parts.find((p) => p.name === 'push-triggers');
    expect(pushPart).toEqual({ name: 'push-triggers', ok: true });
  });

  it('prunes push_devices on session revoke, expired session purge, and member archive', async () => {
    const db = getDb(env.DB);
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');

    // 1. Register a device for Morgan and revoke its session via revokeSession
    await morgan.post('/api/push/register', { platform: 'ios', token: 'revoke-sess-token-01' });
    const [morganRow] = await db.select().from(pushDevices).where(eq(pushDevices.token, 'revoke-sess-token-01')).all();
    expect(morganRow?.session_id).toBeTruthy();
    await revokeSession({ var: { db } } as never, morganRow!.session_id!);
    expect(await db.select().from(pushDevices).where(eq(pushDevices.token, 'revoke-sess-token-01')).all()).toHaveLength(0);

    // 2. Register a device tied to an expired session and purge expired sessions
    const morgan2 = await signedInRequest('morgan');
    await morgan2.post('/api/push/register', { platform: 'android', token: 'expired-sess-token-02' });
    const [expiredRow] = await db.select().from(pushDevices).where(eq(pushDevices.token, 'expired-sess-token-02')).all();
    expect(expiredRow?.session_id).toBeTruthy();
    await db.update(schema.sessions).set({ expires_at: 1 }).where(eq(schema.sessions.id, expiredRow!.session_id!));
    await purgeExpiredSessions(db, Date.now());
    expect(await db.select().from(pushDevices).where(eq(pushDevices.token, 'expired-sess-token-02')).all()).toHaveLength(0);

    // 3. Register a device for Jamie, then archive Jamie via DELETE /api/household/members/jamie
    await jamie.post('/api/push/register', { platform: 'ios', token: 'archive-member-token-03' });
    expect(await db.select().from(pushDevices).where(eq(pushDevices.member_id, 'jamie')).all()).toHaveLength(1);
    const morgan3 = await signedInRequest('morgan');
    const archived = await morgan3.del('/api/household/members/jamie');
    expect(archived.status).toBe(200);
    expect(await db.select().from(pushDevices).where(eq(pushDevices.member_id, 'jamie')).all()).toHaveLength(0);
  });
});
