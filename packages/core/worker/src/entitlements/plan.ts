// The household's entitlements: what it may add and use. The control plane pushes them (setEntitlements on the household
// object, apps/cloud billing); until a push arrives the object uses the defaults its entry gives it (self: everything; hosted:
// the none plan's numbers, which live in apps/cloud/src/plans.ts). Core never knows a price or a plan's numbers.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Entitlements } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { planState } from '../db/schema.ts';

/** The self-hosted edition: one household, everything unlimited. */
export const SELF_ENTITLEMENTS: Entitlements = {
  plan: 'self',
  status: 'active',
  grace_until: null,
  trial_until: null,
  limits: { members: null, frames: null, photos: null, photo_bytes: null, ai_imports_per_month: null },
  features: { rewards: true, google_tasks: true, google_meals: true, google_backup: true },
};

const cap = z.number().int().nonnegative().nullable();

/**
 * What a push must look like. A grace period has an end, an active plan has none. A trial has an end, and only a trial has one.
 * A push from before trials has no trial_until: that reads as none (null).
 */
export const entitlementsSchema = z
  .object({
    plan: z.enum(['self', 'trial', 'plus', 'lifetime', 'comped', 'none']),
    status: z.enum(['active', 'grace']),
    grace_until: z.number().int().nonnegative().nullable(),
    trial_until: z.number().int().nonnegative().nullable().default(null),
    limits: z.object({
      members: cap,
      frames: cap,
      photos: cap,
      photo_bytes: cap,
      ai_imports_per_month: cap,
    }),
    features: z.object({
      rewards: z.boolean(),
      google_tasks: z.boolean(),
      google_meals: z.boolean(),
      google_backup: z.boolean(),
    }),
  })
  .refine((e) => (e.status === 'grace') === (e.grace_until !== null), 'a grace period has an end, an active plan has none')
  .refine((e) => (e.plan === 'trial') === (e.trial_until !== null), 'a trial has an end, and only a trial has one');

/** The entitlements stored for the household, or `fallback` when none was ever pushed (or the stored text no longer parses). */
export async function loadEntitlements(db: Db, fallback: Entitlements): Promise<Entitlements> {
  const row = await db.select({ entitlements: planState.entitlements }).from(planState).where(eq(planState.id, 1)).get();
  if (!row) return fallback;
  const parsed = entitlementsSchema.safeParse(row.entitlements);
  return parsed.success ? parsed.data : fallback;
}

/**
 * Stores the household's entitlements (replacing any earlier push). The caller has validated them. Returns false when they are
 * what is already stored: the control plane pushes the same plan again every hour (its reconcile), and that writes nothing.
 */
export async function storeEntitlements(db: Db, entitlements: Entitlements, now: number): Promise<boolean> {
  const row = await db.select({ entitlements: planState.entitlements }).from(planState).where(eq(planState.id, 1)).get();
  if (row && JSON.stringify(row.entitlements) === JSON.stringify(entitlements)) return false;
  await db
    .insert(planState)
    .values({ id: 1, entitlements, updated_at: now })
    .onConflictDoUpdate({ target: planState.id, set: { entitlements, updated_at: now } });
  return true;
}
