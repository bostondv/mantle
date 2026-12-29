import { beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdLogResponse, HouseholdResponse, MemberResponse } from '@fd/shared';
import { clearHousehold, EXAMPLE, loadExampleHousehold } from './household.ts';
import { anonRequest, env, frameSignedIn, frontFetch, signedInRequest, workerFetch } from './helpers.ts';

beforeEach(loadExampleHousehold);

const kidBody = { name: 'Ivy', color: '#8A5CF6', kid: true, stars: true };

describe('who may change the household', () => {
  it('an anonymous request is refused', async () => {
    expect((await anonRequest('/api/household', { method: 'PATCH', body: JSON.stringify({ name: 'x' }) })).status).toBe(401);
  });

  it('a frame reads the household but every write is 403, even with a bad body', async () => {
    // family settings on frames are on by default (frame-settings.test.ts); off, a frame writes nothing of the household
    expect((await (await signedInRequest('morgan')).patch('/api/household', { frame_family_settings: false })).status).toBe(200);
    const kiosk = await frameSignedIn();
    expect((await kiosk.get('/api/household')).status).toBe(200);
    expect((await kiosk.patch('/api/household', { name: 'Changed' })).status).toBe(403);
    expect((await kiosk.post('/api/household/members', kidBody)).status).toBe(403);
    expect((await kiosk.post('/api/household/members', {})).status).toBe(403);
    expect((await kiosk.patch('/api/household/members/jamie', { name: 'Changed' })).status).toBe(403);
    expect((await kiosk.del('/api/household/members/jamie')).status).toBe(403);
    const morgan = await signedInRequest('morgan');
    expect((await morgan.json<HouseholdResponse>(await morgan.get('/api/household'))).name).toBe('Home');
  });

  it('an adult with an email can write', async () => {
    const as = await signedInRequest('jamie');
    expect((await as.patch('/api/household', { name: 'The Smiths' })).status).toBe(200);
  });

  it('a member whose email was removed loses their sessions, so their next request is 401 (not 403)', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    expect((await morgan.patch('/api/household/members/jamie', { email: null })).status).toBe(200);
    expect((await jamie.patch('/api/household', { name: 'x' })).status).toBe(401);
  });
});

describe('settings', () => {
  it('a write shows on the next read at once', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).name).toBe('Home');
    expect((await as.patch('/api/household', { name: 'The Lakeshores' })).status).toBe(200);
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).name).toBe('The Lakeshores');
  });

  it('a change made outside the Worker shows on the next read (nothing is cached between requests)', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).name).toBe('Home');
    await env.DB.prepare("UPDATE household_settings SET name = 'Direct' WHERE id = 1").run();
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).name).toBe('Direct');
  });

  it('validates the time zone, the location and the calendar fields', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.patch('/api/household', { timezone: 'Mars/Olympus' })).status).toBe(400);
    expect((await as.patch('/api/household', { location: { name: 'Nowhere', lat: 91, lon: 0 } })).status).toBe(400);
    expect((await as.patch('/api/household', {})).status).toBe(400);
    expect((await as.patch('/api/household', { timezone: 'Europe/London', location: { name: 'London', lat: 51.5, lon: -0.12 }, calendar: 'family@group.calendar.google.com', grocery_list: null })).status).toBe(200);
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h).toMatchObject({ timezone: 'Europe/London', location: { name: 'London', lat: 51.5, lon: -0.12 }, calendar: 'family@group.calendar.google.com', groceryList: '' });
    expect(h.clock.timezone).toBe('Europe/London');
  });

  it('any adult orders and hides the side bar sections, and null puts the default back', async () => {
    const as = await signedInRequest('jamie');
    const read = async () => (await as.json<HouseholdResponse>(await as.get('/api/household'))).nav;
    expect(await read()).toBeUndefined();
    expect((await as.patch('/api/household', { nav: { order: ['meals', 'calendar', 'meals'], hidden: ['draw'] } })).status).toBe(200);
    expect(await read()).toEqual({ order: ['meals', 'calendar'], hidden: ['draw'] });
    // the logo and the bottom items are not sections, so they cannot be moved or hidden
    expect((await as.patch('/api/household', { nav: { order: [], hidden: ['settings'] } })).status).toBe(400);
    expect((await as.patch('/api/household', { nav: null })).status).toBe(200);
    expect(await read()).toBeUndefined();
  });
});

describe('chores list', () => {
  it('is null until an adult picks a Tasks list, and a frame cannot change it', async () => {
    const kiosk = await frameSignedIn();
    expect((await kiosk.patch('/api/household', { chores_list: 'L9' })).status).toBe(403);
    const as = await signedInRequest('jamie');
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).choresList).toBeNull();
  });

  it('the primary sets and clears it, the change is logged, and an empty id is refused', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.patch('/api/household', { chores_list: '' })).status).toBe(400);
    expect((await as.patch('/api/household', { chores_list: 'chores-list-id' })).status).toBe(200);
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).choresList).toBe('chores-list-id');
    expect((await as.patch('/api/household', { chores_list: null })).status).toBe(200);
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).choresList).toBeNull();
    const log = await as.json<HouseholdLogResponse>(await as.get('/api/household/log?limit=2'));
    expect(log.entries[0]).toMatchObject({ by: 'morgan', action: 'settings.update', detail: { changes: { chores_list: null } } });
    expect(log.entries[1]).toMatchObject({ by: 'morgan', action: 'settings.update', detail: { changes: { chores_list: 'chores-list-id' } } });
  });

  it('another adult cannot set the household chores list (primary only)', async () => {
    const as = await signedInRequest('jamie');
    expect((await as.patch('/api/household', { chores_list: 'chores-list-id' })).status).toBe(403);
    expect((await as.json<HouseholdResponse>(await as.get('/api/household'))).choresList).toBeNull();
  });
});

describe('members', () => {
  it('adds an adult with a lower-cased email under a slug id, and a kid without one', async () => {
    const as = await signedInRequest('morgan');
    const adult = await as.json<MemberResponse>(await as.post('/api/household/members', { name: 'Théo Ñoël', color: '#123456', email: 'Theo@Example.COM' }));
    expect(adult.member).toMatchObject({ id: 'theo-noel', name: 'Théo Ñoël', color: '#123456', email: 'theo@example.com' });
    const kid = await as.json<MemberResponse>(await as.post('/api/household/members', kidBody));
    expect(kid.member).toMatchObject({ id: 'ivy', kid: true, stars: true });
    expect(kid.member.email).toBeUndefined();
    const again = await as.json<MemberResponse>(await as.post('/api/household/members', { name: 'Ivy', color: '#123456', kid: true }));
    expect(again.member.id).toBe('ivy-2');
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.members.map((m) => m.id)).toEqual(['morgan', 'jamie', 'nora', 'felix', 'theo-noel', 'ivy', 'ivy-2']);
  });

  it('refuses a kid with an email, an adult without one, a bad email and a second use of an email', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.post('/api/household/members', { ...kidBody, email: 'ivy@example.com' })).status).toBe(400);
    expect((await as.post('/api/household/members', { name: 'Grown', color: '#123456' })).status).toBe(400);
    expect((await as.post('/api/household/members', { name: 'Grown', color: '#123456', email: 'not-an-email' })).status).toBe(400);
    expect((await as.post('/api/household/members', { name: 'Grown', color: 'red', email: 'g@example.com' })).status).toBe(400);
    const dup = await as.post('/api/household/members', { name: 'Twin', color: '#123456', email: 'jamie@example.com' });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: 'email_taken' });
  });

  it('keeps the id on rename, and refuses a kid with an email or an adult flag on someone with one', async () => {
    const as = await signedInRequest('morgan');
    const renamed = await as.json<MemberResponse>(await as.patch('/api/household/members/jamie', { name: 'Andy', id: 'changed' }));
    expect(renamed.member).toMatchObject({ id: 'jamie', name: 'Andy' });
    expect((await as.patch('/api/household/members/nora', { email: 'nora@example.com' })).status).toBe(400);
    expect((await as.patch('/api/household/members/jamie', { kid: true })).status).toBe(400);
    expect((await as.patch('/api/household/members/nobody', { name: 'x' })).status).toBe(404);
  });

  it('an email change or removal signs that member out everywhere; the new address works for a sign-in', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    expect((await jamie.get('/api/household')).status).toBe(200);
    expect((await morgan.patch('/api/household/members/jamie', { email: 'jamie.new@example.com' })).status).toBe(200);
    expect((await jamie.get('/api/household')).status).toBe(401);
    const again = await anonRequest('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'jamie' }) });
    expect(again.status).toBe(200);
  });

  it('a member’s Google calendar can be set, changed and cleared, kids included; an empty id is refused', async () => {
    const as = await signedInRequest('morgan');
    const kid = await as.json<MemberResponse>(await as.patch('/api/household/members/nora', { calendar: 'nora@group.calendar.google.com' }));
    expect(kid.member).toMatchObject({ id: 'nora', calendar: 'nora@group.calendar.google.com' });
    const adult = await as.json<MemberResponse>(await as.patch('/api/household/members/jamie', { calendar: null }));
    expect(adult.member.calendar).toBeUndefined();
    expect((await as.patch('/api/household/members/jamie', { calendar: '' })).status).toBe(400);
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.members.find((m) => m.id === 'nora')).toMatchObject({ calendar: 'nora@group.calendar.google.com' });
    expect(h.members.find((m) => m.id === 'jamie')?.calendar).toBeUndefined();
  });

  it('a change of colour or stars leaves the sessions alone', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household/members/jamie', { color: '#E2508F', stars: false })).status).toBe(200);
    expect((await morgan.get('/api/household')).status).toBe(200);
  });

  it('the last adult who can sign in cannot remove their own email or archive themselves (409)', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household/members/jamie', { email: null })).status).toBe(200);
    const self = await morgan.patch('/api/household/members/morgan', { email: null });
    expect(self.status).toBe(409);
    expect(await self.json()).toMatchObject({ error: 'last_adult' });
    expect((await morgan.del('/api/household/members/morgan')).status).toBe(409);
    expect((await morgan.get('/api/household')).status).toBe(200);
  });

  it('archiving someone else signs them out, removes them from the household and from sign-in', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    expect((await morgan.del('/api/household/members/jamie')).status).toBe(200);
    expect((await jamie.get('/api/household')).status).toBe(401);
    const h = await (await signedInRequest('morgan')).json<HouseholdResponse>(await morgan.get('/api/household'));
    expect(h.members.map((m) => m.id)).not.toContain('jamie');
    expect((await morgan.patch('/api/household/members/jamie', { name: 'x' })).status).toBe(404);
    const refused = await anonRequest('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'jamie' }) });
    expect(refused.status).toBe(400);
    // the email stays on the archived row, so it cannot be given to a new member
    expect((await morgan.post('/api/household/members', { name: 'Jamie 2', color: '#123456', email: 'jamie@example.com' })).status).toBe(409);
  });
});

describe('birthdays', () => {
  it('is set on create and on edit, a null clears it, and an edit that leaves it out keeps it', async () => {
    const as = await signedInRequest('morgan');
    const kid = await as.json<MemberResponse>(await as.post('/api/household/members', { ...kidBody, birthday: '2019-03-09' }));
    expect(kid.member.birthday).toBe('2019-03-09');
    const moved = await as.json<MemberResponse>(await as.patch('/api/household/members/jamie', { birthday: '1987-08-08' }));
    expect(moved.member.birthday).toBe('1987-08-08');
    await as.patch('/api/household/members/jamie', { name: 'Andy' });
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.members.find((m) => m.id === 'jamie')?.birthday).toBe('1987-08-08');
    expect(h.members.find((m) => m.id === 'ivy')?.birthday).toBe('2019-03-09');
    const cleared = await as.json<MemberResponse>(await as.patch('/api/household/members/jamie', { birthday: null }));
    expect(cleared.member.birthday).toBeUndefined();
  });

  it('refuses a birthday that is not a real date, is before 1900 or is in the future, and writes nothing', async () => {
    const as = await signedInRequest('morgan');
    expect((await as.post('/api/household/members', { ...kidBody, birthday: '2025-02-30' })).status).toBe(400);
    expect((await as.post('/api/household/members', { ...kidBody, birthday: '1899-12-31' })).status).toBe(400);
    expect((await as.post('/api/household/members', { ...kidBody, birthday: '2026-10-13' })).status).toBe(400);
    expect((await as.patch('/api/household/members/jamie', { birthday: '10/20/1984' })).status).toBe(400);
    expect((await as.patch('/api/household/members/jamie', { birthday: '2026-12-01' })).status).toBe(400);
    // today is the latest birthday: the fixed clock is Mon 2026-10-12
    expect((await as.patch('/api/household/members/jamie', { birthday: '2026-10-12' })).status).toBe(200);
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.members.map((m) => m.id)).toEqual(['morgan', 'jamie', 'nora', 'felix']);
  });

  it('the log says a birthday was added, changed or removed, and never shows the date', async () => {
    const as = await signedInRequest('morgan');
    await as.post('/api/household/members', kidBody);
    await as.patch('/api/household/members/ivy', { birthday: '2019-03-09' });
    await as.patch('/api/household/members/ivy', { birthday: '2019-03-10' });
    await as.patch('/api/household/members/ivy', { birthday: null });
    const log = await as.json<HouseholdLogResponse>(await as.get('/api/household/log?limit=3'));
    expect(log.entries.map((e) => e.detail)).toEqual([
      { id: 'ivy', changes: { birthday: 'removed' } },
      { id: 'ivy', changes: { birthday: 'changed' } },
      { id: 'ivy', changes: { birthday: 'added' } },
    ]);
    const all = await as.json<HouseholdLogResponse>(await as.get('/api/household/log'));
    const text = JSON.stringify(all.entries);
    for (const d of ['2019-03-09', '2019-03-10']) expect(text).not.toContain(d);
  });
});

describe('the change log', () => {
  it('records every write with who made it, newest first, and never an email address', async () => {
    const morgan = await signedInRequest('morgan');
    await morgan.patch('/api/household', { name: 'Home 2' });
    await morgan.patch('/api/household/members/jamie', { email: 'jamie.two@example.com' });
    await morgan.post('/api/household/members', kidBody);
    const log = await morgan.json<HouseholdLogResponse>(await morgan.get('/api/household/log?limit=2'));
    expect(log.entries).toHaveLength(2);
    expect(log.entries[0]).toMatchObject({ by: 'morgan', action: 'member.add' });
    expect(log.entries[1]).toMatchObject({ by: 'morgan', action: 'member.update' });
    const all = await morgan.json<HouseholdLogResponse>(await morgan.get('/api/household/log'));
    expect(all.entries.map((e) => e.action)).toEqual(expect.arrayContaining(['settings.update', 'member.update', 'member.add']));
    // member addresses never appear (a Google calendar id logged by the settings test is not a member's)
    const text = JSON.stringify(all.entries);
    for (const m of EXAMPLE.members) if (m.email) expect(text).not.toContain(m.email);
    expect(text).not.toContain('jamie.two@example.com');
  });
});

describe('no household yet', () => {
  it('serves only the sign-in page, with the import hint, and refuses everything else', async () => {
    await clearHousehold();
    const page = await workerFetch('/signin');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Household not set up — run npm run household:import');
    expect((await workerFetch('/')).status).toBe(503);
    expect((await workerFetch('/api/household')).status).toBe(503);
    expect(await (await workerFetch('/api/household')).json()).toMatchObject({ error: 'household_not_set_up' });
  });

  it('sign-in refuses everyone: dev sign-in and the Google callback both fail', async () => {
    await clearHousehold();
    expect((await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'morgan' }) })).status).toBe(503);
    const google = frontFetch({ IDENTITY_PROVIDER: 'google', GOOGLE_CLIENT_ID: 'client-123', GOOGLE_CLIENT_SECRET: 's' });
    const callback = await google(new Request('http://localhost/api/auth/google/callback?code=x&state=y'));
    expect([callback.status, callback.headers.get('location')]).toEqual([302, '/signin?error=google']);
  });

  it('a household row with no active members is still not set up', async () => {
    await env.DB.prepare('DELETE FROM members').run();
    expect((await workerFetch('/api/household')).status).toBe(503);
  });
});
