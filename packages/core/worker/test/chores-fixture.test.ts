import { beforeAll, describe, expect, it } from 'vitest';
import type { ChoresRangeResponse, ChoresResponse, RewardsResponse } from '@fd/shared';
import { signedInRequest } from './helpers.ts';
import { seedFixtureChores } from './chores-seed.ts';

/** The seeded Monday (2026-10-12 15:20) against what design/mocks/chores.html and rewards.html show. */
describe('seeded fixture day', () => {
  let board: ChoresResponse;
  const of = (profile: string) => board.occurrences.filter((o) => o.profile_id === profile && !o.up_for_grabs);

  beforeAll(async () => {
    await seedFixtureChores();
    const as = await signedInRequest();
    board = await as.json<ChoresResponse>(await as.get('/api/chores?date=2026-10-12'));
  });

  it('has star balances', () => {
    expect(board.today).toBe('2026-10-12');
    expect(board.daypart).toBe('afternoon');
    expect(board.balances).toEqual({ nora: 46, felix: 57 });
  });

  it("Morgan's column: late recycling, plumber done, daycare at 5 PM", () => {
    expect(of('morgan').map((o) => [o.title, o.time, o.done, o.late_days])).toEqual([
      ['Take out recycling', null, false, 1],
      ['Call the plumber', null, true, 0],
      ['Pay daycare invoice', '17:00', false, 0],
    ]);
    expect(board.occurrences.find((o) => o.title === 'Pay daycare invoice')!.due_at).toBe(Date.parse('2026-10-12T17:00:00-04:00'));
    expect(board.progress.morgan).toMatchObject({ done: 1, total: 3 });
  });

  it("Jamie's column and morning chip", () => {
    expect(of('jamie').filter((o) => o.type === 'chore').map((o) => [o.title, o.done])).toEqual([
      ['Fold laundry', false], ['Order Hazel’s gift', true], ['Return library books', false],
    ]);
    expect(board.progress.jamie).toMatchObject({ done: 2, total: 4, parts: { morning: { done: 1, total: 1 } } });
  });

  it('Nora: morning 4/4, evening 0/3, afternoon routines done, soccer bag at 4:15', () => {
    const g = board.progress.nora!;
    expect(g.parts).toEqual({ morning: { done: 4, total: 4 }, afternoon: { done: 3, total: 3 }, evening: { done: 0, total: 3 } });
    expect(of('nora').filter((o) => o.daypart === 'afternoon').map((o) => [o.title, o.stars, o.done])).toEqual([
      ['Unpack lunchbox', 1, true], ['Homework', 2, true], ['Violin 15 min', 2, true],
    ]);
    const soccer = of('nora').find((o) => o.title === 'Pack soccer bag')!;
    expect(soccer).toMatchObject({ time: '16:15', done: true, stars: 1 });
    expect(g.stars_today).toBe(7); // soccer 1 + lunchbox 1 + homework 2 + violin 2 + Pepper 1 (the mock's card counts the afternoon only: 6)
    expect(balances(board)).toEqual([46, 57]);
  });

  it('Felix: morning 3/4, afternoon routines, late fish', () => {
    expect(board.progress.felix!.parts).toEqual({ morning: { done: 3, total: 4 }, afternoon: { done: 2, total: 4 }, evening: { done: 0, total: 3 } });
    expect(of('felix').filter((o) => o.daypart === 'afternoon').map((o) => [o.title, o.done])).toEqual([
      ['Unpack lunchbox', true], ['Read 20 minutes', false], ['Practice piano', true], ['Tidy the Lego', false],
    ]);
    expect(of('felix').find((o) => o.title === 'Feed the fish')).toMatchObject({ late_days: 1, done: false, stars: 1 });
    expect(board.progress.felix!.stars_today).toBe(3);
  });

  it('Household column: Pepper done by Nora, the rest unclaimed', () => {
    const house = board.occurrences.filter((o) => o.up_for_grabs).map((o) => [o.title, o.profile_id, o.done, o.time, o.notes]);
    expect(house).toEqual([
      ['Feed Pepper', 'nora', true, null, null],
      ['Empty dishwasher', null, false, null, null],
      ['Water the plants', null, false, null, 'Mondays'],
      ['Wipe counters', null, false, null, 'After dinner'],
    ]);
    expect(board.household).toEqual({ done: 1, total: 4 });
  });

  it('Nora has nothing late (Thu clear-table and Sun dinner help were ticked later for 0 stars)', () => {
    expect(of('nora').filter((o) => o.late_days > 0)).toEqual([]);
    expect(of('nora').filter((o) => o.type === 'chore').map((o) => o.title)).toEqual(['Pack soccer bag']);
  });

  it('past days show only what was scheduled, with their ticks', async () => {
    const as = await signedInRequest();
    const tue = await as.json<ChoresResponse>(await as.get('/api/chores?date=2026-10-06'));
    expect(tue.occurrences.every((o) => o.late_days === 0)).toBe(true);
    expect(tue.progress.nora!.stars_today).toBe(8);
    const skipped = await as.json<ChoresResponse>(await as.get('/api/chores?date=2026-10-05'));
    expect(skipped.occurrences.find((o) => o.chore_id === 'ch-soccer-bag')).toBeUndefined(); // skip exception
  });

  it('range for a week strip', async () => {
    const as = await signedInRequest();
    const r = await as.json<ChoresRangeResponse>(await as.get('/api/chores?from=2026-10-12&to=2026-10-18'));
    expect(r.days).toHaveLength(7);
    expect(r.days[0]!.total).toBeGreaterThan(20);
    expect((await as.get('/api/chores?from=2026-10-12')).status).toBe(422);
    expect((await as.get('/api/chores?from=2026-01-01&to=2026-12-31')).status).toBe(422);
  });

  it('rewards screen: kids, week strip and affordability', async () => {
    const as = await signedInRequest();
    const r = await as.json<RewardsResponse>(await as.get('/api/rewards'));
    const g = r.kids.find((k) => k.profile_id === 'nora')!;
    expect(g.balance).toBe(46);
    expect(g.week.map((d) => d.stars)).toEqual([8, 9, 4, 7, 8, 3, 7]);
    expect(g.week.map((d) => d.complete)).toEqual([true, true, false, true, true, false, true]); // Thu: violin never ticked; Sun: the Sunday playroom routine never ticked; today: all star chores ticked (the screen draws the open day as 'part')
    expect(r.kids.find((k) => k.profile_id === 'felix')!.balance).toBe(57);
    const byName = (n: string) => r.rewards.find((x) => x.name === n)!;
    expect(byName('Ice cream after dinner')).toMatchObject({ cost: 30, repeatable: true, affordable_by: ['felix', 'nora'] });
    expect(byName('Pick the family movie').affordable_by).toEqual([]); // 60 > 46
    expect(byName('Choose Friday dinner').affordable_by).toEqual(['felix']); // 50 <= 57
    expect(byName('Build-a-Bear trip').affordable_by).toEqual([]);
    expect(r.rewards).toHaveLength(7);
    expect(r.ledger[0]!.at).toBeGreaterThanOrEqual(r.ledger[1]!.at);
  });
});

const balances = (b: ChoresResponse) => [b.balances.nora, b.balances.felix];
