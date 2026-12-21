import { beforeEach, describe, expect, it } from 'vitest';
import type { RedeemRewardResponse, Reward, RewardsResponse, StarAdjustResponse, StarHistoryResponse } from '@fd/shared';
import { clearChores } from './chores-seed.ts';
import { signedInRequest, type SignedIn } from './helpers.ts';

let as: SignedIn;
beforeEach(async () => {
  await clearChores();
  as = await signedInRequest('morgan');
});

const bonus = (profile_id: string, delta: number) => as.post('/api/stars', { profile_id, delta, reason: 'manual' });
const addReward = async (body: Record<string, unknown>): Promise<Reward> => {
  const res = await as.post('/api/rewards', body);
  expect(res.status).toBe(201);
  return (await as.json<{ reward: Reward }>(res)).reward;
};
const list = async () => as.json<RewardsResponse>(await as.get('/api/rewards'));

describe('stars', () => {
  it('bonus and deduction adjust the balance (sum of the ledger) and show in history', async () => {
    const up = await as.json<StarAdjustResponse>(await bonus('nora', 20));
    expect(up).toMatchObject({ balance: 20, entry: { delta: 20, reason: 'manual', by: 'morgan' } });
    expect((await as.json<StarAdjustResponse>(await bonus('nora', -5))).balance).toBe(15);
    const h = await as.json<StarHistoryResponse>(await as.get('/api/stars/nora/history?limit=1'));
    expect(h).toMatchObject({ balance: 15, profile_id: 'nora' });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]!.delta).toBe(-5);
    expect((await list()).balances).toEqual({ nora: 15, felix: 0 });
  });

  it('validates', async () => {
    expect((await bonus('morgan', 5)).status).toBe(422); // adults earn no stars
    expect((await bonus('nora', 0)).status).toBe(400);
    expect((await bonus('nora', 1.5)).status).toBe(400);
    expect((await bonus('nora', -1)).status).toBe(409); // would go below zero
    expect((await as.post('/api/stars', { profile_id: 'nora', delta: 1, reason: 'chore' })).status).toBe(400);
    expect((await as.get('/api/stars/morgan/history')).status).toBe(404);
  });
});

describe('rewards', () => {
  it('creates, lists with affordability, edits and archives', async () => {
    await bonus('nora', 40);
    const a = await addReward({ name: 'Ice cream', emoji: '🍦', cost: 30, repeatable: true, profile_ids: ['nora', 'felix'] });
    const b = await addReward({ name: 'Movie night', cost: 60, repeatable: false, profile_ids: ['nora'] });
    expect(a).toMatchObject({ cost: 30, repeatable: true, profile_ids: ['felix', 'nora'], affordable_by: ['nora'] });
    expect(b).toMatchObject({ emoji: null, affordable_by: [] });
    expect((await list()).rewards.map((r) => r.name)).toEqual(['Ice cream', 'Movie night']);

    const edited = await as.json<{ reward: Reward }>(await as.patch(`/api/rewards/${b.id}`, { cost: 40, profile_ids: ['nora', 'felix'] }));
    expect(edited.reward).toMatchObject({ cost: 40, profile_ids: ['felix', 'nora'], affordable_by: ['nora'] });
    expect((await as.del(`/api/rewards/${a.id}`)).status).toBe(200);
    expect((await list()).rewards.map((r) => r.id)).toEqual([b.id]);
    expect((await as.del(`/api/rewards/${a.id}`)).status).toBe(404);
    expect((await as.patch('/api/rewards/none', { cost: 5 })).status).toBe(404);
  });

  it('defaults to every star member and validates', async () => {
    expect((await addReward({ name: 'Treat', cost: 5 })).profile_ids).toEqual(['felix', 'nora']);
    expect((await as.post('/api/rewards', { name: 'x', cost: 0 })).status).toBe(400);
    expect((await as.post('/api/rewards', { name: 'x', cost: 501 })).status).toBe(400);
    expect((await as.post('/api/rewards', { name: 'x', cost: 5, profile_ids: ['morgan'] })).status).toBe(422);
  });

  it('redeem deducts the cost; 409 when the balance is too low', async () => {
    const r = await addReward({ name: 'Ice cream', cost: 30, repeatable: true, profile_ids: ['nora', 'felix'] });
    const low = await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' });
    expect(low.status).toBe(409);
    expect((await low.json() as { error: string }).error).toBe('insufficient_stars');
    await bonus('nora', 65);
    const ok = await as.json<RedeemRewardResponse>(await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' }));
    expect(ok).toMatchObject({ balance: 35, entry: { delta: -30, reason: 'redeem', ref_id: r.id, label: 'Ice cream', by: 'morgan' } });
    expect((await as.json<RedeemRewardResponse>(await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' }))).balance).toBe(5); // repeatable
    expect((await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' })).status).toBe(409);
    expect((await list()).ledger.map((e) => [e.delta, e.label])).toEqual([[-30, 'Ice cream'], [-30, 'Ice cream'], [65, null]]);
  });

  it('a non-repeatable reward redeems once per member', async () => {
    const r = await addReward({ name: 'Movie', cost: 10, repeatable: false, profile_ids: ['nora', 'felix'] });
    await bonus('nora', 50);
    await bonus('felix', 50);
    expect((await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' })).status).toBe(200);
    const again = await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' });
    expect(again.status).toBe(409);
    expect((await again.json() as { error: string }).error).toBe('already_redeemed');
    expect((await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'felix' })).status).toBe(200);
    const got = (await list()).rewards[0]!;
    expect(got.redeemed_by!.sort()).toEqual(['felix', 'nora']);
    expect(got.affordable_by).toEqual([]);
  });

  it('only assigned star members can redeem', async () => {
    const r = await addReward({ name: 'Rink', cost: 5, profile_ids: ['felix'] });
    await bonus('nora', 50);
    expect((await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' })).status).toBe(422);
    expect((await as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'morgan' })).status).toBe(422);
    expect((await as.post('/api/rewards/missing/redeem', { profile_id: 'felix' })).status).toBe(404);
  });

  it('two concurrent redemptions cannot overspend', async () => {
    const r = await addReward({ name: 'Treat', cost: 30, repeatable: true, profile_ids: ['nora'] });
    await bonus('nora', 40);
    const results = await Promise.all([1, 2, 3].map(() => as.post(`/api/rewards/${r.id}/redeem`, { profile_id: 'nora' })));
    expect(results.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    expect((await list()).balances.nora).toBe(10);
  });
});
