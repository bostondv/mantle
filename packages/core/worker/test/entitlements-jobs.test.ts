// The jobs keep to the plan: a paid part runs only when the plan includes it (Tasks and the meals calendar in the sync, the
// Drive backup in the nightly run), and the nightly run recounts the photo bytes from the bucket.
import { describe, expect, it, vi } from 'vitest';
import type { Entitlements } from '@fd/shared';
import { getDb } from '../src/db/index.ts';
import type { Env } from '../src/env.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { runNightly, runSync, type JobContext } from '../src/household/jobs.ts';
import type { KvStore } from '../src/household/kv.ts';
import { env, householdRpc } from './helpers.ts';

const NOW = Date.UTC(2026, 9, 12, 19, 0);

/** The job's context for a plan. The kv part (expired rows) is not under test here, so its store is left out. */
function ctxWith(plan: Entitlements, over: Partial<Env> = {}): JobContext {
  return {
    db: getDb(env.DB),
    env: { ...env, ...over } as unknown as Env,
    kv: { purgeExpired: () => 0 } as unknown as KvStore,
    now: () => NOW,
    plan,
  };
}

const withFeatures = (features: Partial<Entitlements['features']>): Entitlements => ({
  ...SELF_ENTITLEMENTS,
  features: { ...SELF_ENTITLEMENTS.features, ...features },
});

describe('the sync job keeps to the plan', () => {
  it('runs no Google Tasks part and no meals part on a plan without them', async () => {
    const report = await runSync(ctxWith(withFeatures({ google_tasks: false, google_meals: false }), { TASKS_PROVIDER: 'mock' }));
    const names = report.parts.map((p) => p.name);
    expect(names).not.toContain('chores-tasks');
    expect(names).not.toContain('lists');
    expect(names).not.toContain('member-chores');
    expect(names).not.toContain('meals-calendar');
  });

  it('runs the Tasks and meals parts on a plan that includes them', async () => {
    const report = await runSync(ctxWith(SELF_ENTITLEMENTS, { TASKS_PROVIDER: 'mock' }));
    expect(report.parts.map((p) => p.name)).toEqual(expect.arrayContaining(['chores-tasks', 'lists', 'member-chores', 'meals-calendar']));
  });
});

describe('the nightly job keeps to the plan', () => {
  it('backs up to Drive only on a plan with google_backup', async () => {
    // The backup logs its outcome ([backup] ...). With no Google account in this test it logs that it skipped: that line is
    // the observable of a call.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const backupLines = () => log.mock.calls.filter((args) => String(args[0]).startsWith('[backup]')).length;
    try {
      await runNightly(ctxWith(withFeatures({ google_backup: false })));
      expect(backupLines()).toBe(0);
      await runNightly(ctxWith(withFeatures({ google_backup: true })));
      expect(backupLines()).toBe(1);
    } finally {
      log.mockRestore();
    }
  });

  it('recounts photo_bytes from the bucket: the photo prefixes, whatever wrote them, and not the temporary drafts', async () => {
    // a recipe photo copied in by an import is never metered at upload; the recount is what finds it
    await env.PHOTOS.put('recipes/recount-test.jpg', new Uint8Array(700));
    await env.PHOTOS.put('drafts/recount-test.jpg', new Uint8Array(900));
    const report = await runNightly(ctxWith(SELF_ENTITLEMENTS));
    expect(report.parts.find((p) => p.name === 'usage')?.ok).toBe(true);
    let counted = 0;
    for (const prefix of ['display/', 'thumb/', 'drawings/', 'recipes/']) {
      for (const object of (await env.PHOTOS.list({ prefix })).objects) counted += object.size;
    }
    expect(counted).toBeGreaterThanOrEqual(700);
    expect((await householdRpc().usage()).photo_bytes).toBe(counted);
  });
});
