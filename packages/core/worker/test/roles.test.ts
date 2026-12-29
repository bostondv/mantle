import { beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdLogResponse, HouseholdResponse, MeResponse, MemberResponse } from '@fd/shared';
import { adoptLegacyAccount, KEYS, readAccount } from '../src/google/store.ts';
import { loadExampleHousehold } from './household.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';
import { connectAccount, env, PRIMARY, resetGoogle } from './google-fake.ts';
import { anonRequest, frameSignedIn, kidSignedIn, signedInRequest } from './helpers.ts';

/**
 * Who may do what (auth/roles.ts; the matrix is in docs/design/per-user-sync.md). The example household: morgan is the
 * primary, jamie an adult, nora and felix kids, and there is no frame unless the test pairs one.
 */
beforeEach(async () => {
  await loadExampleHousehold();
  await resetGoogle();
});

describe('role on /api/auth/me', () => {
  it('reports primary, adult and frame', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    const frame = await frameSignedIn('Kitchen frame');
    expect(await morgan.json<MeResponse>(await morgan.get('/api/auth/me'))).toMatchObject({ role: 'primary', member_id: 'morgan' });
    expect(await jamie.json<MeResponse>(await jamie.get('/api/auth/me'))).toMatchObject({ role: 'adult', member_id: 'jamie' });
    expect(await frame.json<MeResponse>(await frame.get('/api/auth/me'))).toMatchObject({ role: 'frame', member_id: null });
  });

  it('a kid on a phone is a frame for every permission', async () => {
    const kid = await kidSignedIn('felix');
    expect(await kid.json<MeResponse>(await kid.get('/api/auth/me'))).toMatchObject({ role: 'frame' });
  });

  it('the household names the primary', async () => {
    const jamie = await signedInRequest('jamie');
    expect((await jamie.json<HouseholdResponse>(await jamie.get('/api/household'))).primaryMember).toBe('morgan');
  });
});

describe('household settings: adults change basics, the primary changes the family bindings', () => {
  it('an adult may change the name and the grocery list', async () => {
    await resetLists();
    await seedAppLists();
    const jamie = await signedInRequest('jamie');
    expect((await jamie.patch('/api/household', { name: 'The Smiths' })).status).toBe(200);
    expect((await jamie.patch('/api/household', { grocery_list: 'groceries' })).status).toBe(200);
  });

  it.each([
    ['family calendar', { calendar: 'family@group.calendar.google.com' }],
    ['chores list', { chores_list: 'chores-list-id' }],
    ['meals on the calendar', { meals_to_calendar: true }],
    ['meal colour', { meals_color: '3' }],
    ['meal calendar slots', { meals_calendar_slots: ['dinner'] }],
    ['primary member', { primary_member: 'jamie' }],
  ])('an adult cannot change the %s (403), and the primary can', async (_what, body) => {
    const jamie = await signedInRequest('jamie');
    const morgan = await signedInRequest('morgan');
    expect((await jamie.patch('/api/household', body)).status).toBe(403);
    expect((await morgan.patch('/api/household', body)).status).toBe(200);
  });

  it('an adult may change the meal times, and the grocery list', async () => {
    await resetLists();
    await seedAppLists();
    const jamie = await signedInRequest('jamie');
    expect((await jamie.patch('/api/household', { meal_times: { breakfast: '07:30', lunch: '12:00', dinner: '18:00' } })).status).toBe(200);
    expect((await jamie.patch('/api/household', { grocery_list: 'groceries' })).status).toBe(200);
  });

  it('a frame cannot change the household at all while family settings on frames are off', async () => {
    // family settings on frames are on by default (frame-settings.test.ts); off, a frame writes nothing of the household
    expect((await (await signedInRequest('morgan')).patch('/api/household', { frame_family_settings: false })).status).toBe(200);
    const frame = await frameSignedIn('Kitchen frame');
    expect((await frame.patch('/api/household', { name: 'x' })).status).toBe(403);
    expect((await frame.patch('/api/household', { calendar: 'x' })).status).toBe(403);
  });

  it('a kid on a phone cannot change the household', async () => {
    const kid = await kidSignedIn('felix');
    expect((await kid.patch('/api/household', { name: 'x' })).status).toBe(403);
  });

  it('a request without a session is refused before any role check', async () => {
    expect((await anonRequest('/api/household', { method: 'PATCH', body: JSON.stringify({ name: 'x' }) })).status).toBe(401);
  });
});

describe('the Google backup is the primary only', () => {
  it('the primary gets past the role check (409 here: nothing connected), an adult and a frame are 403', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    const frame = await frameSignedIn('Kitchen frame');
    expect((await morgan.post('/api/google/backup', {})).status).toBe(409);
    expect((await jamie.post('/api/google/backup', {})).status).toBe(403);
    expect((await frame.post('/api/google/backup', {})).status).toBe(403);
  });
});

describe('member calendars: an adult may change only their own calendar, or a kid\'s', () => {
  it('jamie sets her own calendar and its owner, and a kid\'s calendar', async () => {
    const jamie = await signedInRequest('jamie');
    const own = await jamie.json<MemberResponse>(await jamie.patch('/api/household/members/jamie', { calendar: 'jamie-cal' }));
    expect(own.member).toMatchObject({ calendar: 'jamie-cal', calendarOwner: 'jamie' });
    const kid = await jamie.json<MemberResponse>(await jamie.patch('/api/household/members/nora', { calendar: 'nora-cal' }));
    expect(kid.member).toMatchObject({ calendar: 'nora-cal', calendarOwner: 'jamie' });
  });

  it('jamie cannot set another adult\'s calendar, or name another owner', async () => {
    const jamie = await signedInRequest('jamie');
    expect((await jamie.patch('/api/household/members/morgan', { calendar: 'x-cal' })).status).toBe(403);
    expect((await jamie.patch('/api/household/members/jamie', { calendar_owner: 'morgan' })).status).toBe(403);
    expect((await jamie.patch('/api/household/members/felix', { calendar_owner: 'morgan' })).status).toBe(403);
  });

  it('the primary may set any adult\'s calendar and its owner', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household/members/jamie', { calendar: 'jamie-cal', calendar_owner: 'jamie' })).status).toBe(200);
    expect((await morgan.patch('/api/household/members/felix', { calendar_owner: 'jamie' })).status).toBe(200);
  });

  it('a new member: an adult\'s calendar is the primary\'s to set, a kid\'s defaults to whoever adds them', async () => {
    const jamie = await signedInRequest('jamie');
    const morgan = await signedInRequest('morgan');
    // an adult cannot give another adult a calendar when adding them, and a new adult with no calendar is fine
    expect((await jamie.post('/api/household/members', { name: 'Ivy', color: '#8A5CF6', email: 'ivy@example.com', calendar: 'ivy-cal' })).status).toBe(403);
    expect((await jamie.post('/api/household/members', { name: 'Ivy', color: '#8A5CF6', email: 'ivy@example.com', calendar: null })).status).toBe(201);
    const kid = await jamie.json<MemberResponse>(await jamie.post('/api/household/members', { name: 'Ivy', color: '#8A5CF6', kid: true, calendar: 'ivy-cal' }));
    expect(kid.member).toMatchObject({ calendar: 'ivy-cal', calendarOwner: 'jamie' });
    const adult = await morgan.json<MemberResponse>(await morgan.post('/api/household/members', { name: 'Theo', color: '#8A5CF6', email: 'theo@example.com', calendar: 'theo-cal', calendar_owner: 'theo' }));
    expect(adult.member).toMatchObject({ calendarOwner: 'theo' });
    expect((await morgan.post('/api/household/members', { name: 'Noor', color: '#8A5CF6', email: 'noor@example.com', calendar: 'noor-cal', calendar_owner: 'felix' })).status).toBe(400);
  });

  it('archiving an adult hands their calendars to the primary and forgets their Google connection', async () => {
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household/members/felix', { calendar_owner: 'jamie' })).status).toBe(200);
    expect((await morgan.del('/api/household/members/jamie')).status).toBe(200);
    const felix = (await morgan.json<HouseholdResponse>(await morgan.get('/api/household'))).members.find((m) => m.id === 'felix');
    expect(felix?.calendarOwner).toBe('morgan');
    expect(await readAccount(env.CACHE, { member: 'jamie', primary: 'morgan' })).toBeNull();
  });

  it('an adult who stops signing in hands their calendars to the primary, and keeps their connection', async () => {
    await connectAccount('jamie@example.com', 'rt-jamie', 'jamie');
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household/members/felix', { calendar_owner: 'jamie' })).status).toBe(200);
    expect((await morgan.patch('/api/household/members/jamie', { email: null })).status).toBe(200);
    const felix = (await morgan.json<HouseholdResponse>(await morgan.get('/api/household'))).members.find((m) => m.id === 'felix');
    expect(felix?.calendarOwner).toBe('morgan');
    expect(await readAccount(env.CACHE, { member: 'jamie', primary: 'morgan' })).not.toBeNull();
  });

  it('the primary cannot be archived or lose their sign-in while primary, and a kid\'s calendar defaults to the primary', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.del('/api/household/members/morgan')).status).toBe(409);
    expect((await morgan.patch('/api/household/members/morgan', { email: null })).status).toBe(409);
    const kid = await morgan.json<MemberResponse>(await morgan.patch('/api/household/members/nora', { calendar: 'nora-cal' }));
    expect(kid.member.calendarOwner).toBe('morgan');
  });
});

describe('transfer of the primary role', () => {
  it('only the primary can transfer, and the target must be an active adult who can sign in', async () => {
    const jamie = await signedInRequest('jamie');
    const morgan = await signedInRequest('morgan');
    expect((await jamie.patch('/api/household', { primary_member: 'jamie' })).status).toBe(403);
    expect((await morgan.patch('/api/household', { primary_member: 'nora' })).status).toBe(400);
    expect((await morgan.patch('/api/household', { primary_member: 'felix' })).status).toBe(400);
    expect((await morgan.patch('/api/household', { primary_member: 'nobody' })).status).toBe(400);
    expect((await morgan.patch('/api/household', { primary_member: 'morgan' })).status).toBe(200);
  });

  it('moves the role: the household names the new primary, the roles follow, and the transfer is logged', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    expect((await morgan.patch('/api/household', { primary_member: 'jamie' })).status).toBe(200);

    expect((await jamie.json<HouseholdResponse>(await jamie.get('/api/household'))).primaryMember).toBe('jamie');
    expect((await jamie.json<MeResponse>(await jamie.get('/api/auth/me'))).role).toBe('primary');
    expect((await morgan.json<MeResponse>(await morgan.get('/api/auth/me'))).role).toBe('adult');
    // the new primary can now do what only the primary can, and the old one cannot
    expect((await jamie.patch('/api/household', { chores_list: 'chores-list-id' })).status).toBe(200);
    expect((await morgan.patch('/api/household', { chores_list: 'chores-list-id' })).status).toBe(403);

    const log = await jamie.json<HouseholdLogResponse>(await jamie.get('/api/household/log?limit=5'));
    expect(log.entries.find((e) => e.action === 'primary.transfer')).toMatchObject({ by: 'morgan', detail: { from: 'morgan', to: 'jamie' } });
  });

  it('the legacy Google connection moves to the member it belongs to, not to the new primary', async () => {
    await connectAccount('morgan@example.com', 'rt-legacy', 'morgan');
    // a single connection from before per-member connections, held under the old key
    const account = await readAccount(env.CACHE, PRIMARY);
    await env.CACHE.delete(KEYS.account('morgan'));
    await env.CACHE.put('google:account', JSON.stringify(account));

    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household', { primary_member: 'jamie' })).status).toBe(200);

    expect(await env.CACHE.get('google:account')).toBeNull();
    expect(await readAccount(env.CACHE, { member: 'morgan', primary: 'jamie' })).toMatchObject({ email: 'morgan@example.com' });
    expect(await readAccount(env.CACHE, { member: 'jamie', primary: 'jamie' })).toBeNull();
    expect(await adoptLegacyAccount(env.CACHE, 'jamie')).toBeNull();
  });

  it('the primary cannot be archived or lose their adult status until the role moves', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    expect((await jamie.del('/api/household/members/morgan')).status).toBe(409);
    expect((await morgan.patch('/api/household/members/morgan', { kid: true, email: null })).status).toBe(409);
  });
});

describe('the primary role and the household import', () => {
  it('a fresh example household makes its first adult the primary', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.json<HouseholdResponse>(await morgan.get('/api/household'))).primaryMember).toBe('morgan');
  });
});
