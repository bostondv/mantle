import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type {
  HouseholdConfig, KidStars, RedeemRewardResponse, Reward, RewardsResponse, StarAdjustResponse, StarDay, StarHistoryResponse,
} from '@fd/shared';
import type { AppEnv } from '../env.ts';
import { loadInput } from '../chores/day.ts';
import { occurrencesForRange } from '../chores/occurrences.ts';
import * as stars from '../chores/stars.ts';
import { ChoreError } from '../chores/store.ts';
import { schema } from '../db/index.ts';
import { memberById } from '../household.ts';
import { addDays, dayOf } from '../lib/time.ts';
import { requireFeature } from '../entitlements/guard.ts';

const { rewards, rewardProfiles, starLedger } = schema;

/**
 * Rewards and star adjustments (plan section 3). rewardsRoutes is mounted at /api/rewards, starsRoutes at /api/stars.
 *  GET    /api/rewards                 rewards with affordability, balances, per-kid week strip, recent ledger
 *  POST   /api/rewards                 add a reward
 *  PATCH  /api/rewards/:id, DELETE     edit / archive
 *  POST   /api/rewards/:id/redeem      {profile_id}: a negative ledger row; 409 insufficient_stars / already_redeemed
 *  POST   /api/stars                   {profile_id, delta, reason: 'manual'}: bonus stars or a deduction
 *  GET    /api/stars/:profile_id/history   activity for one member
 * Only members with `stars: true` have a balance. Anyone signed in can do all of it (no roles).
 */
export const rewardsRoutes = new Hono<AppEnv>();
export const starsRoutes = new Hono<AppEnv>();

const memberId = z.string().min(1).max(64);
const rewardFields = {
  name: z.string().trim().min(1).max(120),
  emoji: z.string().max(16).nullable(),
  cost: z.number().int().min(1).max(500),
  repeatable: z.boolean(),
  profile_ids: z.array(memberId).max(16),
};
const createSchema = z.object({
  name: rewardFields.name,
  cost: rewardFields.cost,
  emoji: rewardFields.emoji.optional(),
  repeatable: rewardFields.repeatable.optional(),
  profile_ids: rewardFields.profile_ids.optional(),
});
const patchSchema = z.object(rewardFields).partial();

const sessionMember = (c: { var: AppEnv['Variables'] }) => c.var.session?.member_id ?? null;

function checkProfiles(h: HouseholdConfig, ids: string[] | undefined): string[] {
  const all = stars.starMembers(h);
  if (!ids?.length) return all;
  const uniq = [...new Set(ids)];
  if (uniq.some((id) => !all.includes(id))) throw new ChoreError('not_a_star_member');
  return uniq;
}

async function loadRewards(db: AppEnv['Variables']['db'], balances: Record<string, number>, id?: string): Promise<Reward[]> {
  const rows = await db.select().from(rewards)
    .where(and(isNull(rewards.archived_at), id ? eq(rewards.id, id) : undefined)).orderBy(sql`rowid`);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const links = await db.select().from(rewardProfiles).where(inArray(rewardProfiles.reward_id, ids));
  const redeemed = await db.select({ ref: starLedger.ref_id, profile: starLedger.profile_id }).from(starLedger)
    .where(and(eq(starLedger.reason, 'redeem'), inArray(starLedger.ref_id, ids)));
  return rows.map((r) => {
    const profile_ids = links.filter((l) => l.reward_id === r.id).map((l) => l.profile_id);
    const redeemed_by = [...new Set(redeemed.filter((x) => x.ref === r.id).map((x) => x.profile))];
    const affordable_by = profile_ids.filter((p) => (balances[p] ?? 0) >= r.cost && (r.repeatable || !redeemed_by.includes(p)));
    return { id: r.id, name: r.name, emoji: r.emoji, cost: r.cost, repeatable: r.repeatable, profile_ids, redeemed_by, affordable_by };
  });
}

/** Last 7 days ending today per star member: stars earned and whether every star-bearing assigned chore was done. */
async function kidStars(c: { var: AppEnv['Variables'] }, balances: Record<string, number>): Promise<KidStars[]> {
  const { timezone: tz } = c.var.providers.clock;
  const today = dayOf(c.var.providers.clock.now(), tz);
  const from = addDays(today, -6);
  const input = await loadInput(c.var.db, tz, from, today);
  const occ = occurrencesForRange(input, from, today).filter((o) => o.stars > 0 && !o.up_for_grabs);
  return stars.starMembers(c.var.household).map((id) => {
    const week: StarDay[] = [];
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const due = occ.filter((o) => o.profile_id === id && o.date === d);
      week.push({
        date: d,
        stars: input.completions.filter((x) => x.profile_id === id && x.date === d).reduce((n, x) => n + x.stars_awarded, 0),
        complete: due.length > 0 && due.every((o) => o.done),
      });
    }
    return { profile_id: id, balance: balances[id] ?? 0, today: week[week.length - 1]!.stars, week };
  });
}

rewardsRoutes.get('/', async (c) => {
  const balances = await stars.balances(c.var.db, c.var.household);
  const body: RewardsResponse = {
    rewards: await loadRewards(c.var.db, balances),
    balances,
    kids: await kidStars(c, balances),
    ledger: await stars.ledger(c.var.db, { limit: 50 }),
  };
  return c.json(body);
});

rewardsRoutes.post('/', requireFeature('rewards'), zValidator('json', createSchema), async (c) => {
  const b = c.req.valid('json');
  const profile_ids = checkProfiles(c.var.household, b.profile_ids);
  const id = `rwd-${crypto.randomUUID().slice(0, 8)}`;
  await c.var.db.batch([
    c.var.db.insert(rewards).values({ id, name: b.name, emoji: b.emoji ?? null, cost: b.cost, repeatable: b.repeatable ?? true, archived_at: null }),
    ...profile_ids.map((p) => c.var.db.insert(rewardProfiles).values({ reward_id: id, profile_id: p })),
  ]);
  const [reward] = await loadRewards(c.var.db, await stars.balances(c.var.db, c.var.household), id);
  return c.json({ reward }, 201);
});

rewardsRoutes.patch('/:id', requireFeature('rewards'), zValidator('json', patchSchema), async (c) => {
  const id = c.req.param('id');
  const b = c.req.valid('json');
  const [cur] = await c.var.db.select().from(rewards).where(and(eq(rewards.id, id), isNull(rewards.archived_at)));
  if (!cur) throw new ChoreError('not_found', 404);
  const set: Partial<typeof rewards.$inferInsert> = {};
  if (b.name !== undefined) set.name = b.name;
  if (b.emoji !== undefined) set.emoji = b.emoji;
  if (b.cost !== undefined) set.cost = b.cost;
  if (b.repeatable !== undefined) set.repeatable = b.repeatable;
  const stmts = [];
  if (Object.keys(set).length) stmts.push(c.var.db.update(rewards).set(set).where(eq(rewards.id, id)));
  if (b.profile_ids !== undefined) {
    const ids = checkProfiles(c.var.household, b.profile_ids);
    stmts.push(c.var.db.delete(rewardProfiles).where(eq(rewardProfiles.reward_id, id)));
    for (const p of ids) stmts.push(c.var.db.insert(rewardProfiles).values({ reward_id: id, profile_id: p }));
  }
  if (stmts.length) await c.var.db.batch(stmts as [(typeof stmts)[number], ...(typeof stmts)[number][]]);
  const [reward] = await loadRewards(c.var.db, await stars.balances(c.var.db, c.var.household), id);
  return c.json({ reward });
});

/** Archived, not removed: past redemptions keep their name in the ledger. */
rewardsRoutes.delete('/:id', requireFeature('rewards'), async (c) => {
  const res = await c.var.db.update(rewards).set({ archived_at: c.var.providers.clock.now() })
    .where(and(eq(rewards.id, c.req.param('id')), isNull(rewards.archived_at))).returning({ id: rewards.id });
  if (!res.length) throw new ChoreError('not_found', 404);
  return c.json({ ok: true });
});

rewardsRoutes.post('/:id/redeem', requireFeature('rewards'), zValidator('json', z.object({ profile_id: memberId })), async (c) => {
  const { profile_id } = c.req.valid('json');
  const [reward] = await loadRewards(c.var.db, await stars.balances(c.var.db, c.var.household), c.req.param('id'));
  if (!reward) throw new ChoreError('not_found', 404);
  if (!stars.starMembers(c.var.household).includes(profile_id)) throw new ChoreError('not_a_star_member');
  if (reward.profile_ids.length && !reward.profile_ids.includes(profile_id)) throw new ChoreError('not_eligible');
  const r = await stars.redeem(c.var.db, reward, profile_id, sessionMember(c) ?? profile_id, c.var.providers.clock.now());
  if (!r.ok) throw new ChoreError(r.error, 409);
  const body: RedeemRewardResponse = { balance: await stars.balanceOf(c.var.db, profile_id), entry: { ...r.entry, label: reward.name } };
  return c.json(body);
});

starsRoutes.post(
  '/',
  requireFeature('rewards'),
  zValidator('json', z.object({ profile_id: memberId, delta: z.number().int().min(-1000).max(1000).refine((n) => n !== 0, 'zero'), reason: z.literal('manual') })),
  async (c) => {
    const b = c.req.valid('json');
    if (!stars.starMembers(c.var.household).includes(b.profile_id)) throw new ChoreError('not_a_star_member');
    if (b.delta < 0 && (await stars.balanceOf(c.var.db, b.profile_id)) + b.delta < 0) throw new ChoreError('insufficient_stars', 409);
    const entry = await stars.adjust(c.var.db, b.profile_id, b.delta, sessionMember(c), c.var.providers.clock.now());
    const body: StarAdjustResponse = { balance: await stars.balanceOf(c.var.db, b.profile_id), entry };
    return c.json(body, 201);
  },
);

starsRoutes.get(
  '/:profile_id/history',
  zValidator('query', z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) })),
  async (c) => {
    const id = c.req.param('profile_id');
    if (!memberById(c.var.household, id) || !stars.starMembers(c.var.household).includes(id)) throw new ChoreError('not_found', 404);
    const body: StarHistoryResponse = {
      profile_id: id,
      balance: await stars.balanceOf(c.var.db, id),
      entries: await stars.ledger(c.var.db, { profileId: id, limit: c.req.valid('query').limit }),
    };
    return c.json(body);
  },
);
