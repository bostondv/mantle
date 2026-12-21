import { describe, expect, it, vi } from 'vitest';
import type { Entitlements } from '@fd/shared';
import { meteredProviders } from '../src/entitlements/ai.ts';
import { assertFeature, assertRoom, PlanRefused, roomFull } from '../src/entitlements/guard.ts';
import { entitlementsSchema, SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { allowedWithoutPlan } from '../src/entitlements/write-guard.ts';
import { aiCounterKey, monthOf } from '../src/entitlements/usage.ts';
import type { Providers } from '../src/providers/index.ts';

// The numbers of a capped plan, for the arithmetic tests. No shipped plan has these caps: the real numbers live in
// apps/cloud/src/plans.ts, and core only compares what it is given.
const CAPPED: Entitlements = {
  plan: 'plus',
  status: 'active',
  grace_until: null,
  trial_until: null,
  limits: { members: 5, frames: 1, photos: 200, photo_bytes: null, ai_imports_per_month: 3 },
  features: { rewards: false, google_tasks: false, google_meals: true, google_backup: false },
};

// What a household on no plan holds: every room is empty and no feature is on.
const NONE: Entitlements = {
  plan: 'none',
  status: 'active',
  grace_until: null,
  trial_until: null,
  limits: { members: 0, frames: 0, photos: 0, photo_bytes: 0, ai_imports_per_month: 0 },
  features: { rewards: false, google_tasks: false, google_meals: false, google_backup: false },
};

describe('room arithmetic', () => {
  it('allows the add that lands on the cap and refuses the one past it', () => {
    expect(roomFull(CAPPED, 'members', 4)).toBe(false);
    expect(roomFull(CAPPED, 'members', 5)).toBe(true);
  });

  it('checks the whole amount being added (bytes), not one unit', () => {
    const capped = { ...CAPPED, limits: { ...CAPPED.limits, photo_bytes: 10 } };
    expect(roomFull(capped, 'photo_bytes', 2, 8)).toBe(false);
    expect(roomFull(capped, 'photo_bytes', 2, 9)).toBe(true);
  });

  it('never refuses a room with no cap, however much is used', () => {
    expect(roomFull(CAPPED, 'photo_bytes', Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(roomFull(SELF_ENTITLEMENTS, 'members', 10_000)).toBe(false);
  });

  it('refuses with the cap, the plan and the room, as the 402 body says', () => {
    expect(() => assertRoom(CAPPED, 'members', 5)).toThrow(PlanRefused);
    try {
      assertRoom(CAPPED, 'members', 5);
    } catch (err) {
      expect((err as PlanRefused).refusal).toEqual({ error: 'plan_limit', limit: 'members', plan: 'plus', max: 5 });
    }
  });

  it('keeps refusing after a downgrade below what is already used (nothing is removed; only adding is refused)', () => {
    const downgraded = { ...CAPPED, limits: { ...CAPPED.limits, members: 2 } };
    expect(() => assertRoom(downgraded, 'members', 7)).toThrow(PlanRefused);
  });
});

describe('feature checks', () => {
  it('refuses a feature the plan does not include, with the feature named', () => {
    try {
      assertFeature(CAPPED, 'rewards');
      throw new Error('expected a refusal');
    } catch (err) {
      expect(err).toBeInstanceOf(PlanRefused);
      expect((err as PlanRefused).refusal).toEqual({ error: 'plan_limit', feature: 'rewards', plan: 'plus' });
    }
  });

  it('allows a feature the plan includes, and every feature on the self edition', () => {
    expect(() => assertFeature(CAPPED, 'google_meals')).not.toThrow();
    for (const feature of ['rewards', 'google_tasks', 'google_meals', 'google_backup'] as const) {
      expect(() => assertFeature(SELF_ENTITLEMENTS, feature)).not.toThrow();
    }
  });
});

describe('the month of an AI import is the household time', () => {
  // 2026-12-01 02:00 UTC is still 30 November in Toronto (UTC-5).
  const earlyDecemberUtc = Date.UTC(2026, 11, 1, 2, 0);
  // 2026-12-31 23:30 Toronto is 2027-01-01 in UTC.
  const lateDecemberToronto = Date.UTC(2027, 0, 1, 4, 30);

  it('counts an import against the household month, not the server month', () => {
    expect(monthOf(earlyDecemberUtc, 'America/Toronto')).toBe('2026-11');
    expect(aiCounterKey(earlyDecemberUtc, 'America/Toronto')).toBe('ai:2026-11');
    expect(aiCounterKey(earlyDecemberUtc, 'UTC')).toBe('ai:2026-12');
  });

  it('rolls over at midnight in the household zone', () => {
    expect(aiCounterKey(lateDecemberToronto, 'America/Toronto')).toBe('ai:2026-12');
    expect(aiCounterKey(lateDecemberToronto, 'UTC')).toBe('ai:2027-01');
  });
});

describe('the plan as the control plane pushes it', () => {
  it('accepts the self edition, a plus plan and no plan', () => {
    expect(entitlementsSchema.safeParse(SELF_ENTITLEMENTS).success).toBe(true);
    expect(entitlementsSchema.safeParse(CAPPED).success).toBe(true);
    expect(entitlementsSchema.safeParse(NONE).success).toBe(true);
  });

  it('accepts a trial only with its end, and an end only on a trial', () => {
    const trial = { ...CAPPED, plan: 'trial', trial_until: 1_000 };
    expect(entitlementsSchema.safeParse(trial).success).toBe(true);
    expect(entitlementsSchema.safeParse({ ...CAPPED, plan: 'trial', trial_until: null }).success).toBe(false);
    expect(entitlementsSchema.safeParse({ ...CAPPED, plan: 'plus', trial_until: 1_000 }).success).toBe(false);
  });

  it('refuses the retired free plan', () => {
    expect(entitlementsSchema.safeParse({ ...CAPPED, plan: 'free' }).success).toBe(false);
  });

  it('reads a stored plan from before trials (no trial_until key) as no trial', () => {
    const { trial_until: _trialUntil, ...stored } = CAPPED;
    const parsed = entitlementsSchema.safeParse(stored);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.trial_until).toBeNull();
  });

  it('accepts a grace period only with its end, and an active plan only without one', () => {
    expect(entitlementsSchema.safeParse({ ...CAPPED, status: 'grace', grace_until: 1_000 }).success).toBe(true);
    expect(entitlementsSchema.safeParse({ ...CAPPED, status: 'grace', grace_until: null }).success).toBe(false);
    expect(entitlementsSchema.safeParse({ ...CAPPED, status: 'active', grace_until: 1_000 }).success).toBe(false);
  });

  it('refuses a negative cap, an unknown plan and a non-boolean feature', () => {
    expect(entitlementsSchema.safeParse({ ...CAPPED, limits: { ...CAPPED.limits, members: -1 } }).success).toBe(false);
    expect(entitlementsSchema.safeParse({ ...CAPPED, plan: 'gold' }).success).toBe(false);
    expect(entitlementsSchema.safeParse({ ...CAPPED, features: { ...CAPPED.features, rewards: 'yes' } }).success).toBe(false);
  });
});

describe('the write guard for a household on no plan', () => {
  it('lets every read through, whatever the plan', () => {
    expect(allowedWithoutPlan('GET', '/api/lists')).toBe(true);
    expect(allowedWithoutPlan('HEAD', '/api/household')).toBe(true);
    expect(allowedWithoutPlan('GET', '/api/household/export')).toBe(true);
  });

  it('refuses the household writes, and the answers that use the model or the Drive', () => {
    expect(allowedWithoutPlan('POST', '/api/lists')).toBe(false);
    expect(allowedWithoutPlan('PUT', '/api/meals/2026-10-15/dinner')).toBe(false);
    expect(allowedWithoutPlan('DELETE', '/api/chores/any')).toBe(false);
    expect(allowedWithoutPlan('POST', '/api/household/members')).toBe(false);

    expect(allowedWithoutPlan('POST', '/api/photos/albums/any/upload')).toBe(false);
    expect(allowedWithoutPlan('POST', '/api/import')).toBe(false);
    expect(allowedWithoutPlan('POST', '/api/google/backup')).toBe(false);
    expect(allowedWithoutPlan('POST', '/api/recipes/import/inbox')).toBe(false);
    expect(allowedWithoutPlan('POST', '/recipes/share-target')).toBe(false);
  });

  it('still lets sign-in and sign-out through, the primary delete, and the local test routes', () => {
    expect(allowedWithoutPlan('POST', '/api/auth/signout')).toBe(true);
    expect(allowedWithoutPlan('POST', '/api/auth/pair/approve')).toBe(true);
    expect(allowedWithoutPlan('POST', '/api/household/delete')).toBe(true);
    expect(allowedWithoutPlan('POST', '/api/household/leave')).toBe(true);
    expect(allowedWithoutPlan('POST', '/api/test/state')).toBe(true);
  });
});

describe('metered recipe extractor', () => {
  /** Providers whose extractor answers every call; the charge is what the wrapper adds in front of it. */
  function providersWith() {
    const extractor = {
      fromCaption: vi.fn(async () => ({ title: 'Soup' })),
      fromPhoto: vi.fn(async () => ({ title: 'Cake' })),
      documentText: vi.fn(async () => 'text'),
    };
    // Only the extractor is under test; the rest of the providers object is not read by the wrapper.
    return { providers: { extractor } as unknown as Providers, extractor };
  }

  it('charges once per request, however many model calls the request makes', async () => {
    const { providers, extractor } = providersWith();
    const charge = vi.fn(async () => {});
    const metered = meteredProviders(providers, charge);
    await metered.extractor.fromCaption('one', 'https://example.com/a');
    await metered.extractor.fromPhoto(new ArrayBuffer(1), 'image/jpeg');
    await metered.extractor.documentText(new ArrayBuffer(1), 'application/pdf', 'a.pdf');
    expect(charge).toHaveBeenCalledTimes(1);
    expect(extractor.fromCaption).toHaveBeenCalledTimes(1);
    expect(extractor.fromPhoto).toHaveBeenCalledTimes(1);
    expect(extractor.documentText).toHaveBeenCalledTimes(1);
  });

  it('charges nothing when the request never reaches the model', async () => {
    const { providers } = providersWith();
    const charge = vi.fn(async () => {});
    meteredProviders(providers, charge);
    expect(charge).not.toHaveBeenCalled();
  });

  it('does not call the model when the charge is refused', async () => {
    const { providers, extractor } = providersWith();
    const refusal = new PlanRefused({ error: 'plan_limit', limit: 'ai_imports_per_month', plan: 'plus', max: 3 });
    const metered = meteredProviders(providers, async () => {
      throw refusal;
    });
    await expect(metered.extractor.fromCaption('x', undefined)).rejects.toBe(refusal);
    expect(extractor.fromCaption).not.toHaveBeenCalled();
  });
});
