import { beforeEach, describe, expect, it } from 'vitest';
import type { Chore, ChoreResponse, ChoresResponse, CompleteChoreResponse, StarHistoryResponse } from '@fd/shared';
import { clearChores } from './chores-seed.ts';
import { env, frameSignedIn, signedInRequest, type SignedIn } from './helpers.ts';

// The app clock is fixed to Mon 2026-10-12 15:20 America/Toronto.
const TODAY = '2026-10-12';
let as: SignedIn;

beforeEach(async () => {
  await clearChores();
  as = await signedInRequest('jamie');
});

const create = async (body: Record<string, unknown>): Promise<Chore> => {
  const res = await as.post('/api/chores', body);
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  return (await as.json<ChoreResponse>(res)).chore;
};
const board = async (date = TODAY) => as.json<ChoresResponse>(await as.get(`/api/chores?date=${date}`));
const tick = (id: string, body: Record<string, unknown>) => as.post(`/api/chores/${id}/complete`, body);
const untick = (id: string, body: Record<string, unknown>) => as.del(`/api/chores/${id}/complete`, { body: JSON.stringify(body) });
const titles = (b: ChoresResponse) => b.occurrences.map((o) => o.title);
/** Titles due on the day itself (leaves out late carry-over from earlier days). */
const dueTitles = (b: ChoresResponse) => b.occurrences.filter((o) => o.late_days === 0).map((o) => o.title);

describe('create and validate', () => {
  it('creates a chore for two kids with a repeat, a time and stars (a copy each)', async () => {
    const c = await create({ title: 'Feed the cat', emoji: '🐈', type: 'chore', profile_ids: ['nora', 'felix'], rrule: 'FREQ=DAILY', time: '18:00', stars: 2, notes: 'Wet food' });
    expect(c).toMatchObject({ rrule: 'FREQ=DAILY', start_date: TODAY, until_date: null, up_for_grabs: false, profile_ids: ['nora', 'felix'] });
    const b = await board();
    expect(b.occurrences.map((o) => [o.profile_id, o.time, o.stars, o.emoji, o.notes])).toEqual([
      ['nora', '18:00', 2, '🐈', 'Wet food'], ['felix', '18:00', 2, '🐈', 'Wet food'],
    ]);
    expect((await as.json<{ chore: Chore }>(await as.get(`/api/chores/${c.id}`))).chore.title).toBe('Feed the cat');
  });

  it('creates a routine with a part of the day; chores get no part and routines no time', async () => {
    const r = await create({ title: 'Brush teeth', type: 'routine', profile_ids: ['nora'], rrule: 'FREQ=DAILY', daypart: 'evening', time: '19:00' });
    expect(r).toMatchObject({ daypart: 'evening', time: null });
    const ch = await create({ title: 'Mow', type: 'chore', profile_ids: ['morgan'], daypart: 'morning' });
    expect(ch.daypart).toBeNull();
    const b = await board();
    expect(b.progress.nora!.parts).toEqual({ evening: { done: 0, total: 1 } });
  });

  it('rejects bad input', async () => {
    const bad = async (body: Record<string, unknown>) => (await as.post('/api/chores', body)).status;
    expect(await bad({ title: 'x', type: 'chore' })).toBe(422); // no profile
    expect(await bad({ title: 'x', type: 'routine', profile_ids: ['nora'] })).toBe(422); // no daypart
    expect(await bad({ title: 'x', type: 'chore', profile_ids: ['nobody'] })).toBe(422);
    expect(await bad({ title: 'x', type: 'chore', profile_ids: ['nora'], up_for_grabs: true })).toBe(422);
    expect(await bad({ title: 'x', type: 'chore', profile_ids: ['nora'], rrule: 'FREQ=NOPE' })).toBe(422);
    expect(await bad({ title: 'x', type: 'chore', profile_ids: ['nora'], time: '25:00' })).toBe(422);
    expect(await bad({ title: '', type: 'chore', profile_ids: ['nora'] })).toBe(400);
    expect(await bad({ title: 'x', type: 'chore', profile_ids: ['nora'], stars: -1 })).toBe(400);
    expect((await as.get('/api/chores/missing')).status).toBe(404);
  });
});

describe('late rules over the API', () => {
  it('a missed one-off shows late today and disappears once ticked the next day', async () => {
    const c = await create({ title: 'Call vet', type: 'chore', profile_ids: ['morgan'], start_date: '2026-10-10' });
    const b = await board();
    expect(b.occurrences[0]).toMatchObject({ chore_id: c.id, date: '2026-10-10', late_days: 2, done: false });
    const ticked = await as.json<CompleteChoreResponse>(await tick(c.id, { date: '2026-10-10', profile_id: 'morgan' }));
    expect(ticked.occurrence).toMatchObject({ done: true, late_days: 0 });
    expect((await board()).occurrences[0]).toMatchObject({ done: true, late_days: 2 }); // still listed the day it was ticked
  });

  it('only the newest copy shows when the next comes due', async () => {
    await create({ title: 'Weekly', type: 'chore', profile_ids: ['morgan'], rrule: 'FREQ=WEEKLY;BYDAY=MO,SU', start_date: '2026-10-01' });
    const b = await board(); // Monday: Sunday's copy is hidden by today's
    expect(b.occurrences.map((o) => [o.date, o.late_days])).toEqual([[TODAY, 0]]);
    const tue = await board('2026-10-13');
    expect(tue.occurrences).toHaveLength(0); // not today, no carry-over
  });
});

describe('completing, stars and undo', () => {
  it('ticking awards the chore stars to a star member; unticking reverses it', async () => {
    const c = await create({ title: 'Tidy', type: 'chore', profile_ids: ['nora'], stars: 3 });
    const res = await as.json<CompleteChoreResponse>(await tick(c.id, { date: TODAY, profile_id: 'nora', completed_by: 'nora' }));
    expect(res.balances).toEqual({ nora: 3, felix: 0 });
    expect(res.occurrence).toMatchObject({ done: true, completed_by: 'nora' });
    expect((await board()).balances.nora).toBe(3);

    const hist = await as.json<StarHistoryResponse>(await as.get('/api/stars/nora/history'));
    expect(hist).toMatchObject({ balance: 3 });
    expect(hist.entries[0]).toMatchObject({ delta: 3, reason: 'chore', by: 'nora', label: 'Tidy' });

    const undone = await as.json<CompleteChoreResponse>(await untick(c.id, { date: TODAY, profile_id: 'nora' }));
    expect(undone.balances.nora).toBe(0);
    expect(undone.occurrence).toMatchObject({ done: false, completed_at: null });
    expect((await as.json<StarHistoryResponse>(await as.get('/api/stars/nora/history'))).entries).toHaveLength(0);
  });

  it('ticking twice is a no-op (one ledger row)', async () => {
    const c = await create({ title: 'Tidy', type: 'chore', profile_ids: ['nora'], stars: 3 });
    await tick(c.id, { date: TODAY, profile_id: 'nora' });
    await tick(c.id, { date: TODAY, profile_id: 'nora' });
    expect((await board()).balances.nora).toBe(3);
  });

  it('adults complete without earning stars; completed_by defaults to the signed-in member', async () => {
    const c = await create({ title: 'Bins', type: 'chore', profile_ids: ['morgan'], stars: 5 });
    const res = await as.json<CompleteChoreResponse>(await tick(c.id, { date: TODAY, profile_id: 'morgan' }));
    expect(res.occurrence).toMatchObject({ done: true, completed_by: 'jamie' });
    expect(res.balances).toEqual({ nora: 0, felix: 0 });
  });

  it('each copy is ticked on its own', async () => {
    const c = await create({ title: 'Both', type: 'chore', profile_ids: ['nora', 'felix'], stars: 1 });
    await tick(c.id, { date: TODAY, profile_id: 'felix' });
    const b = await board();
    expect(b.occurrences.map((o) => [o.profile_id, o.done])).toEqual([['nora', false], ['felix', true]]);
    expect(b.balances).toEqual({ nora: 0, felix: 1 });
  });

  it('up for grabs: one copy a day, whoever ticks it gets the stars', async () => {
    const c = await create({ title: 'Dishwasher', type: 'chore', up_for_grabs: true, rrule: 'FREQ=DAILY', stars: 2 });
    let b = await board();
    expect(b.occurrences).toHaveLength(1);
    expect(b.occurrences[0]).toMatchObject({ profile_id: null, up_for_grabs: true, done: false });
    await tick(c.id, { date: TODAY, completed_by: 'felix' });
    b = await board();
    expect(b.occurrences[0]).toMatchObject({ profile_id: 'felix', done: true, completed_by: 'felix' });
    expect(b.balances).toEqual({ nora: 0, felix: 2 });
    expect(b.household).toEqual({ done: 1, total: 1 });
    expect((await tick(c.id, { date: TODAY, completed_by: 'nora' })).status).toBe(409);
    await untick(c.id, { date: TODAY });
    expect((await board()).balances.felix).toBe(0);
  });

  it('refuses ticks that make no sense', async () => {
    const c = await create({ title: 'Mon only', type: 'chore', profile_ids: ['nora'], rrule: 'FREQ=WEEKLY;BYDAY=MO' });
    expect((await tick(c.id, { date: '2026-10-13', profile_id: 'nora' })).status).toBe(422); // future
    expect((await tick(c.id, { date: '2026-10-11', profile_id: 'nora' })).status).toBe(422); // not scheduled
    expect((await tick(c.id, { date: TODAY, profile_id: 'felix' })).status).toBe(422); // not assigned
    expect((await tick(c.id, { date: TODAY })).status).toBe(422); // no profile
    expect((await tick('nope', { date: TODAY, profile_id: 'nora' })).status).toBe(404);
  });
});

describe('edit scopes', () => {
  const series = () => create({ title: 'Walk', type: 'chore', profile_ids: ['nora'], rrule: 'FREQ=DAILY', start_date: '2026-10-05', stars: 1 });
  const patch = (id: string, q: string, body: Record<string, unknown>) => as.patch(`/api/chores/${id}${q}`, body);
  const on = (date: string) => board(date);

  it('this: skips the day and adds an edited one-off; other days are untouched', async () => {
    const c = await series();
    const res = await patch(c.id, `?scope=this&date=${TODAY}`, { title: 'Walk (long)', time: '16:00' });
    expect(res.status).toBe(200);
    const out = await as.json<ChoreResponse>(res);
    expect(out.created).toMatchObject({ title: 'Walk (long)', rrule: null, start_date: TODAY });
    expect(dueTitles(await on(TODAY))).toEqual(['Walk (long)']);
    expect(titles(await on('2026-10-11'))).toEqual(['Walk']);
    expect(titles(await on('2026-10-13'))).toEqual(['Walk']); // the series carries on
    expect((await patch(c.id, '?scope=this', { title: 'x' })).status).toBe(422); // date required
  });

  it('this: a tick on that day moves with the edited copy', async () => {
    const c = await series();
    await tick(c.id, { date: TODAY, profile_id: 'nora' });
    await patch(c.id, `?scope=this&date=${TODAY}`, { title: 'Walk (long)' });
    expect((await on(TODAY)).occurrences.find((o) => o.date === TODAY)).toMatchObject({ title: 'Walk (long)', done: true });
  });

  it('following: ends the series the day before and starts an edited one', async () => {
    const c = await series();
    await tick(c.id, { date: TODAY, profile_id: 'nora' });
    const out = await as.json<ChoreResponse>(await patch(c.id, `?scope=following&date=${TODAY}`, { title: 'Run', stars: 3 }));
    expect(out.chore.until_date).toBe('2026-10-11');
    expect(out.created).toMatchObject({ title: 'Run', start_date: TODAY, rrule: 'FREQ=DAILY', stars: 3 });
    expect(titles(await on('2026-10-11'))).toEqual(['Walk']);
    expect(dueTitles(await on(TODAY))).toEqual(['Run']);
    expect((await on(TODAY)).occurrences.find((o) => o.date === TODAY)!.done).toBe(true); // completions from that day on follow the new series
  });

  it('following from the first day edits the whole series in place', async () => {
    const c = await series();
    const out = await as.json<ChoreResponse>(await patch(c.id, '?scope=following&date=2026-10-05', { title: 'Renamed' }));
    expect(out.created).toBeUndefined();
    expect(titles(await on('2026-10-06'))).toEqual(['Renamed']);
  });

  it('all: edits in place, can retarget profiles and convert chore to routine', async () => {
    const c = await series();
    await patch(c.id, '?scope=all', { profile_ids: ['felix'], type: 'routine', daypart: 'morning', rrule: 'FREQ=WEEKLY;BYDAY=MO' });
    const b = await board();
    expect(b.occurrences.map((o) => [o.profile_id, o.type, o.daypart])).toEqual([['felix', 'routine', 'morning']]);
    expect((await patch(c.id, '?scope=all', { type: 'chore', profile_ids: [] })).status).toBe(422);
  });

  it('a one-off is always edited in place', async () => {
    const c = await create({ title: 'Once', type: 'chore', profile_ids: ['morgan'] });
    const out = await as.json<ChoreResponse>(await patch(c.id, `?scope=this&date=${TODAY}`, { title: 'Twice' }));
    expect(out.created).toBeUndefined();
    expect(titles(await board())).toEqual(['Twice']);
  });
});

describe('delete scopes', () => {
  it('this skips one day, following ends the series, all archives and keeps history', async () => {
    const c = await create({ title: 'Walk', type: 'chore', profile_ids: ['nora'], rrule: 'FREQ=DAILY', start_date: '2026-10-05', stars: 1 });
    await tick(c.id, { date: TODAY, profile_id: 'nora' });
    expect((await as.del(`/api/chores/${c.id}?scope=this&date=2026-10-08`)).status).toBe(200);
    expect(titles(await board('2026-10-08'))).toEqual([]);
    expect(titles(await board('2026-10-09'))).toEqual(['Walk']);
    expect((await as.del(`/api/chores/${c.id}?scope=following&date=2026-10-10`)).status).toBe(200);
    expect(titles(await board('2026-10-09'))).toEqual(['Walk']);
    expect(titles(await board('2026-10-10'))).toEqual([]);
    expect((await as.del(`/api/chores/${c.id}?scope=following`)).status).toBe(422);
    expect((await as.del(`/api/chores/${c.id}`)).status).toBe(200);
    expect((await as.get(`/api/chores/${c.id}`)).status).toBe(404);
    expect(titles(await board('2026-10-06'))).toEqual([]);
    expect((await board()).balances.nora).toBe(1); // stars already earned stay
    expect((await as.del(`/api/chores/${c.id}`)).status).toBe(404);
  });
});

describe('access', () => {
  it('needs a session', async () => {
    const { anonRequest } = await import('./helpers.ts');
    expect((await anonRequest('/api/chores')).status).toBe(401);
  });
  it('rejects bad queries', async () => {
    expect((await as.get('/api/chores?date=nope')).status).toBe(400);
    expect((await as.get('/api/chores?date=2026-13-45')).status).toBe(400);
  });
});

describe('"Who\'s adding?" on a chore', () => {
  const createdBy = async (id: string) =>
    (await env.DB.prepare('select created_by from chores where id = ?').bind(id).first<{ created_by: string | null }>())!.created_by;

  it('a frame records the member named at its screen, else the frame itself; a phone its own member', async () => {
    const kiosk = await frameSignedIn('Kitchen frame');
    const named = await kiosk.json<ChoreResponse>(await kiosk.post('/api/chores', { title: 'Empty bins', type: 'chore', profile_ids: ['nora'], added_by: 'felix' }));
    expect(await createdBy(named.chore.id)).toBe('felix');
    const unnamed = await kiosk.json<ChoreResponse>(await kiosk.post('/api/chores', { title: 'Feed fish', type: 'chore', up_for_grabs: true }));
    expect(await createdBy(unnamed.chore.id)).toBe('Kitchen frame');
    const phone = await create({ title: 'Walk dog', type: 'chore', profile_ids: ['nora'], added_by: 'felix' });
    expect(await createdBy(phone.id)).toBe('jamie');
  });

  it('rejects an added_by that is not a household member', async () => {
    expect((await as.post('/api/chores', { title: 'x', type: 'chore', added_by: 'nobody' })).status).toBe(400);
  });
});
