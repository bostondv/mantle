import { beforeEach, describe, expect, it } from 'vitest';
import type { DevicesResponse, HouseholdLogResponse, HouseholdResponse, MemberResponse } from '@fd/shared';
import { loadExampleHousehold } from './household.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';
import { frameSignedIn, kidSignedIn, signedInRequest, type SignedIn } from './helpers.ts';

/**
 * What a wall frame may change (auth/roles.ts familyWrite): the family-safe settings while "Allow family settings on frames" is
 * on, and nothing else, ever. A kid's phone never. Adults as before.
 */
let morgan: SignedIn;
let frame: SignedIn;

beforeEach(async () => {
  await loadExampleHousehold();
  await resetLists();
  await seedAppLists();
  morgan = await signedInRequest('morgan');
  frame = await frameSignedIn('Kitchen frame');
});

const allow = async (on: boolean) => expect((await morgan.patch('/api/household', { frame_family_settings: on })).status).toBe(200);
const household = async () => morgan.json<HouseholdResponse>(await morgan.get('/api/household'));
const log = async () => (await morgan.json<HouseholdLogResponse>(await morgan.get('/api/household/log?limit=50'))).entries;

type Write = [what: string, send: (as: SignedIn) => Promise<Response>, ok: number];

const settings = (what: string, body: Record<string, unknown>): Write => [what, (as) => as.patch('/api/household', body), 200];
const WRITES: Write[] = [
  settings('family name', { name: 'The Smiths' }),
  settings('time zone', { timezone: 'America/Vancouver' }),
  settings('weather place', { location: { name: 'Kingston', lat: 44.23, lon: -76.48 } }),
  settings('navigation', { nav: { order: ['lists', 'calendar'], hidden: ['draw'] } }),
  settings('meal times', { meal_times: { breakfast: '07:00', lunch: '12:30', dinner: '18:15' } }),
  settings('meals on the calendar', { meals_to_calendar: true }),
  settings('meal slots on the calendar', { meals_calendar_slots: ['lunch', 'dinner'] }),
  settings('meal colour', { meals_color: '3' }),
  settings('grocery list', { grocery_list: 'groceries' }),
  ['pantry staples', (as) => as.put('/api/pantry', { items: ['rice'] }), 200],
  ['an adult’s name, colour and birthday', (as) => as.patch('/api/household/members/jamie', { name: 'Jay', color: '#2AAFC2', birthday: '1986-02-03' }), 200],
  ['a kid’s name', (as) => as.patch('/api/household/members/nora', { name: 'Nor' }), 200],
  ['a new kid', (as) => as.post('/api/household/members', { name: 'Sam', color: '#2AAFC2', kid: true, birthday: '2020-05-05' }), 201],
];

describe('family-safe writes from a wall frame', () => {
  it('are allowed by default', async () => {
    expect((await household()).frameFamilySettings).toBe(true);
  });

  it.each(WRITES)('%s: allowed while the switch is on', async (_what, send, ok) => {
    expect((await send(frame)).status).toBe(ok);
  });

  it.each(WRITES)('%s: refused while the switch is off', async (_what, send) => {
    await allow(false);
    expect((await send(frame)).status).toBe(403);
  });

  it.each(WRITES)('%s: refused from a kid’s phone', async (_what, send) => {
    expect((await send(await kidSignedIn('felix'))).status).toBe(403);
  });

  it.each(WRITES)('%s: an adult is as before, switch off or on', async (_what, send, ok) => {
    await allow(false);
    // the meals on the calendar are the primary's, so the primary stands for "an adult" here
    expect((await send(morgan)).status).toBe(ok);
  });

  it('are logged under the frame’s name', async () => {
    const since = (await log())[0]?.id ?? 0;
    await frame.patch('/api/household', { name: 'The Smiths' });
    await frame.put('/api/pantry', { items: ['rice'] });
    await frame.patch('/api/household/members/nora', { name: 'Nor' });
    await frame.post('/api/household/members', { name: 'Sam', color: '#2AAFC2', kid: true });
    const mine = (await log()).filter((e) => e.id > since && e.by === 'frame:Kitchen frame').map((e) => e.action);
    expect(mine.sort()).toEqual(['member.add', 'member.update', 'pantry.update', 'settings.update']);
    expect((await household()).name).toBe('The Smiths');
  });

  it('answer a member without a calendar or email being set', async () => {
    const res = await frame.post('/api/household/members', { name: 'Sam', color: '#2AAFC2', kid: true });
    expect((await frame.json<MemberResponse>(res)).member).toMatchObject({ name: 'Sam', kid: true });
  });
});

describe('never from a wall frame, switch on', () => {
  const NEVER: [what: string, send: (as: SignedIn) => Promise<Response>][] = [
    ['switch family settings', (as) => as.patch('/api/household', { frame_family_settings: true })],
    ['primary member', (as) => as.patch('/api/household', { primary_member: 'jamie' })],
    ['family calendar', (as) => as.patch('/api/household', { calendar: 'x' })],
    ['chores list', (as) => as.patch('/api/household', { chores_list: 'x' })],
    ['an allowed field beside a forbidden one', (as) => as.patch('/api/household', { name: 'Sneaky', calendar: 'x' })],
    ['an allowed field beside an unknown one', (as) => as.patch('/api/household', { name: 'Sneaky', plan: 'x' })],
    ['pantry with an unknown field', (as) => as.put('/api/pantry', { items: [], other: 1 })],
    ['a member’s email', (as) => as.patch('/api/household/members/jamie', { email: 'x@example.com' })],
    ['a member’s role', (as) => as.patch('/api/household/members/jamie', { kid: true })],
    ['a member’s stars', (as) => as.patch('/api/household/members/nora', { stars: false })],
    ['a member’s calendar', (as) => as.patch('/api/household/members/nora', { name: 'Nor', calendar: 'x' })],
    ['adding an adult', (as) => as.post('/api/household/members', { name: 'A', color: '#2AAFC2', email: 'a@example.com' })],
    ['adding an adult without saying so', (as) => as.post('/api/household/members', { name: 'A', color: '#2AAFC2' })],
    ['adding a kid with an email', (as) => as.post('/api/household/members', { name: 'A', color: '#2AAFC2', kid: true, email: null })],
    ['archiving a member', (as) => as.del('/api/household/members/nora')],
    ['leaving', (as) => as.post('/api/household/leave')],
    ['invitations', (as) => as.post('/api/household/invites', { name: 'A' })],
    ['the invitation list', (as) => as.get('/api/household/invites')],
    ['connecting Google', (as) => as.get('/api/google/connect')],
    ['disconnecting Google', (as) => as.post('/api/google/disconnect', {})],
    ['a chores sync', (as) => as.put('/api/me/chore-mirror', { create: true })],
    ['a list sync', (as) => as.put('/api/lists/groceries/syncs/me', { create: true })],
    ['calendar links', (as) => as.post('/api/calendar/subscriptions', { name: 'x', url: 'https://example.com/a.ics' })],
    ['connected apps and tokens', (as) => as.get('/api/me/mcp-tokens')],
    ['the import token', (as) => as.post('/api/me/import-token', {})],
    ['reading the import token', (as) => as.get('/api/me/import-token')],
    ['notifications', (as) => as.patch('/api/push/prefs', { chores: false })],
    ['export', (as) => as.get('/api/household/export')],
    ['backups', (as) => as.post('/api/google/backup', {})],
    ['the household log', (as) => as.get('/api/household/log')],
    ['deleting the household', (as) => as.post('/api/household/delete', { confirm: 'x' })],
  ];

  it.each(NEVER)('%s is refused (403)', async (_what, send) => {
    const before = await household();
    expect((await send(frame)).status).toBe(403);
    const after = await household();
    expect({ ...after, clock: null }).toEqual({ ...before, clock: null });
  });

  it('other devices: a frame and a kid’s phone see and remove only themselves', async () => {
    const other = (await morgan.json<DevicesResponse>(await morgan.get('/api/devices'))).devices.find((d) => d.current)!.id;
    for (const as of [frame, await kidSignedIn('felix')]) {
      const seen = (await as.json<DevicesResponse>(await as.get('/api/devices'))).devices;
      expect(seen.map((d) => d.current)).toEqual([true]);
      expect((await as.del(`/api/devices/${other}`)).status).toBe(403);
      expect((await as.del(`/api/devices/${seen[0]!.id}`)).status).toBe(200);
    }
  });
});
