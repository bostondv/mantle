// The plan's checks. A refusal is a PlanRefused, thrown: the household app answers it 402 (household/app.ts onError), and
// the import route rethrows it past its own failure handling so the caller sees the 402, not an extraction failure.
//
// Race rule: a check and the write it guards must not be separated by an await on anything outside the object (R2, Google,
// the lobby, the directory). The object runs one request at a time between such awaits, and its SQLite calls are synchronous,
// so a check made right before the insert holds. Uploads therefore check after the bucket write, and give back what they
// wrote when they are refused (photos/upload routes).
import type { Context, MiddlewareHandler } from 'hono';
import type { Entitlements, PlanFeature, PlanRefusal, PlanRoom } from '@fd/shared';
import type { AppEnv } from '../env.ts';
import { addCounter, aiCounterKey, countFrames, countMembers, countPhotos, counterValue, PHOTO_BYTES_KEY } from './usage.ts';

export class PlanRefused extends Error {
  readonly refusal: PlanRefusal;

  constructor(refusal: PlanRefusal) {
    super(refusal.error);
    this.name = 'PlanRefused';
    this.refusal = refusal;
  }
}

/** Whether `used` plus `adding` would pass the room's cap. A null cap is no cap. */
export function roomFull(plan: Entitlements, room: PlanRoom, used: number, adding = 1): boolean {
  const max = plan.limits[room];
  return max !== null && used + adding > max;
}

/** Throws (PlanRefused, with the cap) when `used` plus `adding` would pass the room's cap. A read is never checked. */
export function assertRoom(plan: Entitlements, room: PlanRoom, used: number, adding = 1): void {
  const max = plan.limits[room];
  if (roomFull(plan, room, used, adding)) throw new PlanRefused({ error: 'plan_limit', limit: room, plan: plan.plan, max: max! });
}

/** Throws when the plan does not include the feature. */
export function assertFeature(plan: Entitlements, feature: PlanFeature): void {
  if (!plan.features[feature]) throw new PlanRefused({ error: 'plan_limit', feature, plan: plan.plan });
}

/** What is used of a room now, read from the object's own tables and counters. */
async function usedOf(c: Context<AppEnv>, room: PlanRoom): Promise<number> {
  const db = c.var.db;
  const now = c.var.providers.clock.now();
  switch (room) {
    case 'members':
      return countMembers(db);
    case 'frames':
      return countFrames(db, now);
    case 'photos':
      return countPhotos(db);
    case 'photo_bytes':
      return counterValue(db, PHOTO_BYTES_KEY);
    case 'ai_imports_per_month':
      return counterValue(db, aiCounterKey(now, c.var.household.timezone));
  }
}

/** The counter a room's use is kept in, for the rooms that have one (the rest are counts of rows). */
function counterKeyOf(c: Context<AppEnv>, room: PlanRoom): string | null {
  if (room === 'photo_bytes') return PHOTO_BYTES_KEY;
  if (room === 'ai_imports_per_month') return aiCounterKey(c.var.providers.clock.now(), c.var.household.timezone);
  return null;
}

/** Refuses (PlanRefused) when adding `adding` to the room would pass its cap. Call it right before the write it guards. */
export async function requireRoom(c: Context<AppEnv>, room: PlanRoom, adding = 1): Promise<void> {
  assertRoom(c.var.plan, room, await usedOf(c, room), adding);
}

/**
 * Refuses like requireRoom, then takes `amount` from a counter room (photo_bytes, ai_imports_per_month) in the same step, so
 * the next check sees it. Pair a failed write with releaseRoom.
 */
export async function reserveRoom(c: Context<AppEnv>, room: PlanRoom, amount = 1): Promise<void> {
  await requireRoom(c, room, amount);
  const key = counterKeyOf(c, room);
  if (key === null) throw new Error(`reserveRoom: ${room} is a count of rows, not a counter`);
  await addCounter(c.var.db, key, amount);
}

/** Gives back what reserveRoom took (a write that did not happen). */
export async function releaseRoom(c: Context<AppEnv>, room: PlanRoom, amount: number): Promise<void> {
  const key = counterKeyOf(c, room);
  if (key === null) throw new Error(`releaseRoom: ${room} is a count of rows, not a counter`);
  await addCounter(c.var.db, key, -amount);
}

/** Route guard: refuses (402) when the plan does not include the feature. Reads are not guarded. */
export function requireFeature(feature: PlanFeature): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    assertFeature(c.var.plan, feature);
    await next();
  };
}

/** The same check inside a handler, for a request that uses a feature only in some of its forms (a Tasks list in a PATCH). */
export function checkFeature(c: Context<AppEnv>, feature: PlanFeature): void {
  assertFeature(c.var.plan, feature);
}
