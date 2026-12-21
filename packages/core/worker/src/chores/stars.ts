import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { HouseholdConfig, StarLedgerEntry } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';


const { starLedger, chores, completions, rewards } = schema;

/** Members who earn and spend stars (`stars: true` in the household). */
export const starMembers = (h: HouseholdConfig): string[] => h.members.filter((m) => m.stars).map((m) => m.id);

/** Balance = sum of the member's ledger rows. Every star member appears (0 when empty). */
export async function balances(db: Db, h: HouseholdConfig): Promise<Record<string, number>> {
  const rows = await db
    .select({ profile_id: starLedger.profile_id, total: sql<number>`COALESCE(SUM(${starLedger.delta}), 0)` })
    .from(starLedger)
    .groupBy(starLedger.profile_id);
  const out: Record<string, number> = {};
  for (const id of starMembers(h)) out[id] = 0;
  for (const r of rows) if (r.profile_id in out) out[r.profile_id] = Number(r.total);
  return out;
}

export async function balanceOf(db: Db, profileId: string): Promise<number> {
  const [r] = await db
    .select({ total: sql<number>`COALESCE(SUM(${starLedger.delta}), 0)` })
    .from(starLedger)
    .where(eq(starLedger.profile_id, profileId));
  return Number(r?.total ?? 0);
}

/** Newest-first ledger rows with a label (chore title or reward name) resolved where possible. */
export async function ledger(db: Db, opts: { profileId?: string; limit: number }): Promise<StarLedgerEntry[]> {
  const rows = await db
    .select()
    .from(starLedger)
    .where(opts.profileId ? eq(starLedger.profile_id, opts.profileId) : undefined)
    .orderBy(desc(starLedger.at), desc(starLedger.id))
    .limit(opts.limit);

  const compIds = rows.filter((r) => r.reason === 'chore' && r.ref_id).map((r) => Number(r.ref_id)).filter(Number.isInteger);
  const rewardIds = rows.filter((r) => r.reason === 'redeem' && r.ref_id).map((r) => r.ref_id!);
  const titleByComp = new Map<string, string>();
  if (compIds.length) {
    const found = await db
      .select({ id: completions.id, title: chores.title })
      .from(completions)
      .innerJoin(chores, eq(chores.id, completions.chore_id))
      .where(inArray(completions.id, compIds));
    for (const f of found) titleByComp.set(String(f.id), f.title);
  }
  const nameByReward = new Map<string, string>();
  if (rewardIds.length) {
    for (const r of await db.select({ id: rewards.id, name: rewards.name }).from(rewards).where(inArray(rewards.id, rewardIds))) {
      nameByReward.set(r.id, r.name);
    }
  }
  return rows.map((r) => ({
    id: r.id,
    profile_id: r.profile_id,
    delta: r.delta,
    reason: r.reason,
    ref_id: r.ref_id,
    at: r.at,
    by: r.by,
    label: r.reason === 'chore' ? (titleByComp.get(r.ref_id ?? '') ?? null) : r.reason === 'redeem' ? (nameByReward.get(r.ref_id ?? '') ?? null) : null,
  }));
}

export async function adjust(db: Db, profileId: string, delta: number, by: string | null, at: number): Promise<StarLedgerEntry> {
  const [row] = await db.insert(starLedger).values({ profile_id: profileId, delta, reason: 'manual', ref_id: null, at, by }).returning();
  return { id: row!.id, profile_id: profileId, delta, reason: 'manual', ref_id: null, at, by, label: null };
}

export type RedeemResult =
  | { ok: true; entry: StarLedgerEntry }
  | { ok: false; error: 'insufficient_stars' | 'already_redeemed' };

/**
 * Redeems a reward: one conditional INSERT, so the balance check and the negative row are atomic (no double spend
 * from two devices). A non-repeatable reward can be redeemed once per member.
 */
export async function redeem(
  db: Db, reward: { id: string; cost: number; repeatable: boolean }, profileId: string, by: string | null, at: number,
): Promise<RedeemResult> {
  if (!reward.repeatable) {
    const [prior] = await db
      .select({ id: starLedger.id })
      .from(starLedger)
      .where(and(eq(starLedger.reason, 'redeem'), eq(starLedger.ref_id, reward.id), eq(starLedger.profile_id, profileId)))
      .limit(1);
    if (prior) return { ok: false, error: 'already_redeemed' };
  }
  // RETURNING, not meta.changes: a household object's run() reports no change count. The row comes back only if it was written.
  const inserted = await db.all<{ id: number }>(sql`
    INSERT INTO star_ledger (profile_id, delta, reason, ref_id, at, "by")
    SELECT ${profileId}, ${-reward.cost}, 'redeem', ${reward.id}, ${at}, ${by}
    WHERE (SELECT COALESCE(SUM(delta), 0) FROM star_ledger WHERE profile_id = ${profileId}) >= ${reward.cost}
      ${reward.repeatable ? sql`` : sql`AND NOT EXISTS (SELECT 1 FROM star_ledger WHERE reason = 'redeem' AND ref_id = ${reward.id} AND profile_id = ${profileId})`}
    RETURNING id
  `);
  if (!inserted.length) return { ok: false, error: 'insufficient_stars' };
  const [row] = await db
    .select()
    .from(starLedger)
    .where(and(eq(starLedger.profile_id, profileId), eq(starLedger.reason, 'redeem'), eq(starLedger.ref_id, reward.id)))
    .orderBy(desc(starLedger.id))
    .limit(1);
  return { ok: true, entry: { id: row!.id, profile_id: profileId, delta: row!.delta, reason: 'redeem', ref_id: reward.id, at, by, label: null } };
}
