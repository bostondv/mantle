// Unified push dispatcher: respects per-member preferences, prunes invalid device tokens,
// records deliveries in KV (`test:pushes`) during local unconfigured runs, and no-ops cleanly when unset.
import { eq } from 'drizzle-orm';
import type { PushCategory, PushPlatform, PushPrefs } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { pushDevices, pushPrefs } from '../db/schema.ts';
import type { Env } from '../env.ts';
import { apnsConfigured, sendApnsPush } from './apns.ts';
import { fcmConfigured, sendFcmPush } from './fcm.ts';

export const DEFAULT_PUSH_PREFS: PushPrefs = {
  enabled: true,
  calendar: true,
  chores: true,
  meals: true,
  lists: false,
};

export const TEST_PUSHES_KEY = 'test:pushes';
const MAX_TEST_PUSHES = 100;

export interface PushPayload {
  title: string;
  body: string;
  path: string;
  collapseId?: string;
}

export interface SendPushOptions {
  now?: number;
  fetchImpl?: typeof fetch;
  /** a device whose send throws counts as not sent, and the others are still tried (default: the error is thrown) */
  keepGoing?: boolean;
}

export interface SendPushResult {
  sent: number;
  pruned: number;
  skipped?: 'prefs' | 'no_devices' | 'unconfigured';
}

export interface RecordedTestPush {
  member_id: string;
  /** one of PushCategory, or the id of the host's notice category */
  category: string;
  platform: PushPlatform;
  token: string;
  title: string;
  body: string;
  path: string;
  at: number;
}

/** True when at least one native push provider (APNs or FCM) is configured. */
export function pushConfigured(
  env: Pick<
    Env,
    'APNS_KEY_ID' | 'APNS_TEAM_ID' | 'APNS_PRIVATE_KEY' | 'APNS_BUNDLE_ID' | 'FCM_PROJECT_ID' | 'FCM_CLIENT_EMAIL' | 'FCM_PRIVATE_KEY'
  >,
): boolean {
  return apnsConfigured(env) || fcmConfigured(env);
}

/** Reads a member's notification preferences, falling back to DEFAULT_PUSH_PREFS when unset. */
export async function loadPushPrefs(db: Db, memberId: string): Promise<PushPrefs> {
  const row = await db.select().from(pushPrefs).where(eq(pushPrefs.member_id, memberId)).get();
  if (!row) return { ...DEFAULT_PUSH_PREFS };
  return {
    enabled: row.enabled,
    calendar: row.calendar,
    chores: row.chores,
    meals: row.meals,
    lists: row.lists,
  };
}

/** Counts registered push devices for a member. */
export async function countPushDevices(db: Db, memberId: string): Promise<number> {
  const rows = await db.select({ id: pushDevices.id }).from(pushDevices).where(eq(pushDevices.member_id, memberId)).all();
  return rows.length;
}

async function recordTestPushes(kv: KVNamespace, entries: RecordedTestPush[]): Promise<void> {
  const existing = (await kv.get<RecordedTestPush[]>(TEST_PUSHES_KEY, 'json')) ?? [];
  const next = [...existing, ...entries].slice(-MAX_TEST_PUSHES);
  await kv.put(TEST_PUSHES_KEY, JSON.stringify(next));
}

/** Sends a push notification to all registered devices for a single member. */
export async function sendPushToMember(
  env: Env,
  db: Db,
  memberId: string,
  category: PushCategory,
  payload: PushPayload,
  opts: SendPushOptions = {},
): Promise<SendPushResult> {
  const prefs = await loadPushPrefs(db, memberId);
  if (!prefs.enabled || !prefs[category]) return { sent: 0, pruned: 0, skipped: 'prefs' };
  return deliverPush(env, db, memberId, category, payload, opts);
}

/** Sends to a member's devices without looking at their preferences: the caller has. */
export async function deliverPush(
  env: Env,
  db: Db,
  memberId: string,
  category: string,
  payload: PushPayload,
  opts: SendPushOptions = {},
): Promise<SendPushResult> {
  const devices = await db.select().from(pushDevices).where(eq(pushDevices.member_id, memberId)).all();
  if (devices.length === 0) return { sent: 0, pruned: 0, skipped: 'no_devices' };

  const hasApns = apnsConfigured(env);
  const hasFcm = fcmConfigured(env);
  const now = opts.now ?? Date.now();

  if (!hasApns && !hasFcm) {
    if (env.ENV === 'local') {
      await recordTestPushes(
        env.CACHE,
        devices.map((d) => ({
          member_id: memberId,
          category,
          platform: d.platform,
          token: d.token,
          title: payload.title,
          body: payload.body,
          path: payload.path,
          at: now,
        })),
      );
      return { sent: devices.length, pruned: 0 };
    }
    return { sent: 0, pruned: 0, skipped: 'unconfigured' };
  }

  let sent = 0;
  let pruned = 0;

  for (const device of devices) {
    const send =
      device.platform === 'ios' && hasApns ? sendApnsPush : device.platform === 'android' && hasFcm ? sendFcmPush : null;
    if (!send) continue;
    try {
      const res = await send(env, device.token, payload, opts);
      if (res.ok) sent++;
      else if (res.invalidToken) {
        await db.delete(pushDevices).where(eq(pushDevices.id, device.id));
        pruned++;
      }
    } catch (err) {
      if (!opts.keepGoing) throw err;
      console.error(`[push] send failed: ${err instanceof Error ? err.name : 'unknown'}`);
    }
  }

  return { sent, pruned };
}

/** Sends a push notification to every member in the household with at least one registered device. */
export async function sendPushToHousehold(
  env: Env,
  db: Db,
  category: PushCategory,
  payload: PushPayload,
  opts: SendPushOptions = {},
): Promise<SendPushResult> {
  const rows = await db.select({ member_id: pushDevices.member_id }).from(pushDevices).all();
  const memberIds = [...new Set(rows.map((r) => r.member_id))];
  if (memberIds.length === 0) return { sent: 0, pruned: 0, skipped: 'no_devices' };

  const results = await Promise.allSettled(
    memberIds.map((memberId) => sendPushToMember(env, db, memberId, category, payload, opts)),
  );
  let sent = 0;
  let pruned = 0;
  for (const r of results) {
    if (r.status === 'fulfilled') {
      sent += r.value.sent;
      pruned += r.value.pruned;
    }
  }
  return { sent, pruned };
}
