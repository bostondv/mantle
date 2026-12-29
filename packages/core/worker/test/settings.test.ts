import { beforeEach, describe, expect, it } from 'vitest';
import type { DeviceSettings, DevicesResponse, ListsResponse, MeResponse } from '@fd/shared';
import { loadExampleHousehold } from './household.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';
import { resetAuthTables } from './auth-util.ts';
import { anonRequest, frameSignedIn, signedInRequest } from './helpers.ts';

/**
 * Personal Settings (docs/design/per-user-sync.md, "Settings (personal)"): the device settings a frame or phone keeps for its
 * own session, the household's grocery list (an app list, live only), the grocery list's archive guard and the role of each
 * write the Settings screen makes. The example household: morgan is the primary, jamie an adult, nora a kid.
 */
beforeEach(async () => {
  await loadExampleHousehold();
  await resetAuthTables();
  await resetLists();
  await seedAppLists();
});

const json = <T>(res: Response) => res.json() as Promise<T>;

describe('device settings (frame and phone, per session)', () => {
  it('a new session has the defaults, named after the device', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    expect(await json<DeviceSettings>(await frame.get('/api/devices/me/settings'))).toEqual({
      name: 'Kitchen frame',
      dim_minutes: 5,
      screensaver_minutes: 1,
      off_minutes: 10,
      sleep_from: null,
      sleep_to: null,
      brightness: 100,
    });
  });

  it('a patch is kept: the next read with the same session (a reload) gives back what was saved', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    const saved = await frame.patch('/api/devices/me/settings', { brightness: 60, screensaver_minutes: 10, sleep_from: '22:00', sleep_to: '06:30' });
    expect(saved.status).toBe(200);
    expect(await json<DeviceSettings>(await frame.get('/api/devices/me/settings'))).toMatchObject({
      brightness: 60,
      screensaver_minutes: 10,
      sleep_from: '22:00',
      sleep_to: '06:30',
    });
  });

  it('one patch may set one field: the others keep their stored values', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    await frame.patch('/api/devices/me/settings', { brightness: 40 });
    await frame.patch('/api/devices/me/settings', { screensaver_minutes: 5 });
    expect(await json<DeviceSettings>(await frame.get('/api/devices/me/settings'))).toMatchObject({ brightness: 40, screensaver_minutes: 5 });
  });

  it('settings belong to the session: a phone and a frame keep their own', async () => {
    const frame = await frameSignedIn('Hallway frame');
    const morgan = await signedInRequest('morgan');
    await frame.patch('/api/devices/me/settings', { brightness: 50 });
    expect(await json<DeviceSettings>(await morgan.get('/api/devices/me/settings'))).toMatchObject({ brightness: 100, name: expect.any(String) });
  });

  it('a rename sets the name in the device list too', async () => {
    const morgan = await signedInRequest('morgan');
    const before = await json<DevicesResponse>(await morgan.get('/api/devices'));
    expect(before.devices.find((d) => d.current)?.device_name).not.toBe('Den iPad');
    expect((await morgan.patch('/api/devices/me/settings', { name: 'Den iPad' })).status).toBe(200);
    expect(await json<DeviceSettings>(await morgan.get('/api/devices/me/settings'))).toMatchObject({ name: 'Den iPad' });
    const after = await json<DevicesResponse>(await morgan.get('/api/devices'));
    expect(after.devices.find((d) => d.current)?.device_name).toBe('Den iPad');
  });

  it('validates every field: range, allowed values, sleep window (both ends or neither, not equal)', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    const bad: Record<string, unknown>[] = [
      {},
      { brightness: 10 },
      { brightness: 101 },
      { brightness: 60.5 },
      { screensaver_minutes: 7 },
      { dim_minutes: 4 },
      { off_minutes: -1 },
      { screensaver_minutes: 61 },
      { name: '   ' },
      { sleep_from: '25:00', sleep_to: '06:00' },
      { sleep_from: '22:00' },
      { sleep_to: '06:30' },
      { sleep_from: '22:00', sleep_to: '22:00' },
      { sleep_from: '22:00', sleep_to: null },
    ];
    for (const body of bad) expect([body, (await frame.patch('/api/devices/me/settings', body)).status]).toEqual([body, 400]);
    expect(await json<DeviceSettings>(await frame.get('/api/devices/me/settings'))).toMatchObject({ brightness: 100, sleep_from: null, sleep_to: null });
  });

  it('a window can be turned off with both ends null', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    await frame.patch('/api/devices/me/settings', { sleep_from: '22:00', sleep_to: '06:30' });
    expect((await frame.patch('/api/devices/me/settings', { sleep_from: null, sleep_to: null })).status).toBe(200);
    expect(await json<DeviceSettings>(await frame.get('/api/devices/me/settings'))).toMatchObject({ sleep_from: null, sleep_to: null });
  });

  it('needs a session', async () => {
    expect((await anonRequest('/api/devices/me/settings')).status).toBe(401);
    expect((await anonRequest('/api/devices/me/settings', { method: 'PATCH', body: JSON.stringify({ brightness: 50 }) })).status).toBe(401);
  });
});

describe('unpair and revoke', () => {
  it('a frame unpairs itself (signed out), and cannot remove another device', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    const morgan = await signedInRequest('morgan');
    const list = await json<DevicesResponse>(await frame.get('/api/devices'));
    const self = list.devices.find((d) => d.current)!;
    // a frame gets 403 for any id but its own, known or not
    expect((await frame.del(`/api/devices/${'0'.repeat(63)}1`)).status).toBe(403);
    const bossId = (await json<DevicesResponse>(await morgan.get('/api/devices'))).devices.find((d) => d.current)!.id;
    expect((await frame.del(`/api/devices/${bossId}`)).status).toBe(403);
    const res = await frame.del(`/api/devices/${self.id}`);
    expect(await json(res)).toEqual({ ok: true, signed_out: true });
    expect((await frame.get('/api/auth/me')).status).toBe(401);
    expect((await morgan.get('/api/devices/me/settings')).status).toBe(200);
  });

  it('an adult revokes a frame; the frame is signed out at its next request', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    const morgan = await signedInRequest('morgan');
    const target = (await json<DevicesResponse>(await morgan.get('/api/devices'))).devices.find((d) => d.kind === 'frame')!;
    expect(await json(await morgan.del(`/api/devices/${target.id}`))).toEqual({ ok: true, signed_out: false });
    expect((await frame.get('/api/devices/me/settings')).status).toBe(401);
  });
});

describe('the grocery list is an app list (live)', () => {
  it('accepts a live app list, and null to clear it', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household', { grocery_list: 'costco' })).status).toBe(200);
    expect((await morgan.patch('/api/household', { grocery_list: null })).status).toBe(200);
  });

  it('refuses a Google Tasks id, an unknown id and an archived list (400)', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.patch('/api/household', { grocery_list: 'MDEyMzQ1Njc4OTAxMjM0NTY3ODk' })).status).toBe(400);
    expect((await morgan.patch('/api/household', { grocery_list: 'nope' })).status).toBe(400);
    expect((await morgan.del('/api/lists/costco')).status).toBe(204);
    expect((await morgan.patch('/api/household', { grocery_list: 'costco' })).status).toBe(400);
  });

  it('the grocery list cannot be archived while it is the grocery list (409), and can once it is moved', async () => {
    const morgan = await signedInRequest('morgan');
    const blocked = await morgan.del('/api/lists/groceries');
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({ error: 'grocery_list', message: 'Pick another grocery list first' });
    const lists = await json<ListsResponse>(await morgan.get('/api/lists'));
    expect(lists.lists.some((l) => l.id === 'groceries')).toBe(true);
    expect((await morgan.patch('/api/household', { grocery_list: 'costco' })).status).toBe(200);
    expect((await morgan.del('/api/lists/groceries')).status).toBe(204);
  });

  it('a frame and an adult get the same answers on the guard', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    expect((await frame.del('/api/lists/groceries')).status).toBe(409);
    const jamie = await signedInRequest('jamie');
    expect((await jamie.del('/api/lists/groceries')).status).toBe(409);
    expect((await jamie.del('/api/lists/costco')).status).toBe(204);
  });
});

describe('who may write what (the Settings screen follows this)', () => {
  it('a frame with family settings off writes nothing of the household; its own device settings only', async () => {
    // family settings on frames are on by default (frame-settings.test.ts); off, a frame writes nothing of the household
    expect((await (await signedInRequest('morgan')).patch('/api/household', { frame_family_settings: false })).status).toBe(200);
    const frame = await frameSignedIn('Kitchen frame');
    expect((await frame.patch('/api/household', { name: 'Nope' })).status).toBe(403);
    expect((await frame.post('/api/household/members', { name: 'Nope', color: '#3D74F2', kid: true })).status).toBe(403);
    expect((await frame.patch('/api/household/members/jamie', { name: 'Nope' })).status).toBe(403);
    expect((await frame.patch('/api/devices/me/settings', { brightness: 80 })).status).toBe(200);
  });

  it('an adult changes their own profile, calendar and the grocery list, but not the family bindings', async () => {
    const jamie = await signedInRequest('jamie');
    expect((await jamie.patch('/api/household/members/jamie', { name: 'Jamie K', color: '#E2508F' })).status).toBe(200);
    expect((await jamie.patch('/api/household/members/jamie', { calendar: 'jamie@example.com', calendar_owner: 'jamie' })).status).toBe(200);
    expect((await jamie.patch('/api/household', { grocery_list: 'costco' })).status).toBe(200);
    expect((await jamie.patch('/api/household', { chores_list: 'x' })).status).toBe(403);
    expect((await jamie.patch('/api/household', { calendar: 'family@group.calendar.google.com' })).status).toBe(403);
    expect((await jamie.patch('/api/household/members/morgan', { calendar: 'morgan@example.com', calendar_owner: 'jamie' })).status).toBe(403);
  });

  it('the primary sets a kid calendar through the primary connection (owner = primary)', async () => {
    const morgan = await signedInRequest('morgan');
    const res = await morgan.patch('/api/household/members/nora', { calendar: 'nora@example.com', calendar_owner: 'morgan' });
    expect(res.status).toBe(200);
    const { member } = await json<{ member: { calendarOwner?: string } }>(res);
    expect(member.calendarOwner).toBe('morgan');
  });

  it('an adult sees the role on /api/auth/me the Settings screen reads', async () => {
    const jamie = await signedInRequest('jamie');
    expect(await json<MeResponse>(await jamie.get('/api/auth/me'))).toMatchObject({ role: 'adult' });
  });
});
