import { beforeEach, describe, expect, it } from 'vitest';
import type { DevicesResponse } from '@fd/shared';
import { anonRequest, env, homeSessionCookie, signedInRequest } from './helpers.ts';
import { resetAuthTables } from './auth-util.ts';

beforeEach(async () => {
  await resetAuthTables();
  await env.DB.prepare('delete from sessions').run();
});

const insertFrame = async (id = 'f'.repeat(64)) => {
  const now = Date.now();
  await env.DB.prepare('insert into sessions (id, kind, member_id, device_name, user_agent, created_at, last_seen_at, expires_at) values (?, ?, null, ?, ?, ?, ?, ?)')
    .bind(id, 'frame', 'Kitchen frame', 'Mozilla/5.0 (Linux; Android 12; wv) AppleWebKit/537.36 Chrome/106.0 Safari/537.36', now, now, now + 86_400_000)
    .run();
  return id;
};

describe('devices', () => {
  it('lists every live session and marks the caller', async () => {
    const morgan = await signedInRequest('morgan');
    await signedInRequest('jamie');
    await insertFrame();
    await env.DB.prepare("insert into sessions (id, kind, member_id, device_name, created_at, last_seen_at, expires_at) values (?, 'phone', 'morgan', 'old', 1, 1, 2)").bind('e'.repeat(64)).run();
    const { devices } = await morgan.json<DevicesResponse>(await morgan.get('/api/devices'));
    expect(devices.length).toBe(3); // the expired one is hidden
    expect(devices.filter((d) => d.current).length).toBe(1);
    expect(devices.find((d) => d.current)).toMatchObject({ kind: 'phone', member_id: 'morgan' });
    const frame = devices.find((d) => d.kind === 'frame')!;
    expect(frame).toMatchObject({ device_name: 'Kitchen frame', member_id: null, user_agent: 'Android WebView', current: false });
    expect(frame.id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('revoking another device signs it out at its next request', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await signedInRequest('jamie');
    expect((await jamie.get('/api/household')).status).toBe(200);
    const { devices } = await morgan.json<DevicesResponse>(await morgan.get('/api/devices'));
    const target = devices.find((d) => d.member_id === 'jamie')!;
    const res = await morgan.del(`/api/devices/${target.id}`);
    expect(await res.json()).toEqual({ ok: true, signed_out: false });
    expect((await jamie.get('/api/household')).status).toBe(401);
    const page = await anonRequest('/', { headers: { accept: 'text/html', cookie: jamie.cookie } });
    expect(page.headers.get('location')).toBe('/signin');
    expect((await morgan.get('/api/household')).status).toBe(200);
  });

  it('revoking yourself signs you out', async () => {
    const morgan = await signedInRequest('morgan');
    const { devices } = await morgan.json<DevicesResponse>(await morgan.get('/api/devices'));
    const res = await morgan.del(`/api/devices/${devices[0]!.id}`);
    expect(await res.json()).toEqual({ ok: true, signed_out: true });
    expect((await morgan.get('/api/devices')).status).toBe(401);
  });

  it('404 for unknown ids, 400 for malformed ones', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.del(`/api/devices/${'0'.repeat(64)}`)).status).toBe(404);
    expect((await morgan.del('/api/devices/nope')).status).toBe(400);
  });

  it('a frame session cannot revoke devices', async () => {
    const { workerFetch } = await import('./helpers.ts');
    const { hashToken } = await import('../src/auth/session.ts');
    const token = 'ab'.repeat(32);
    await insertFrame(await hashToken(token, env.SESSION_KEY));
    const morgan = await signedInRequest('morgan');
    const { devices } = await morgan.json<DevicesResponse>(await morgan.get('/api/devices'));
    const res = await workerFetch(`/api/devices/${devices.find((d) => d.member_id === 'morgan')!.id}`, { method: 'DELETE', headers: { cookie: await homeSessionCookie(token) } });
    expect(res.status).toBe(403);
    expect((await morgan.get('/api/devices')).status).toBe(200);
  });

  it('sign out revokes the session row', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.post('/api/auth/signout')).status).toBe(200);
    expect((await env.DB.prepare('select count(*) n from sessions').first<{ n: number }>())!.n).toBe(0);
  });
});

describe('nightly cleanup', () => {
  // the lobby purges its own pairings, links, codes, invitations, mail and counters hourly (lobby.test.ts)
  it('purges expired sessions and keeps live ones', async () => {
    const { purgeExpiredAuth } = await import('../src/auth/cleanup.ts');
    const { getDb } = await import('../src/db/index.ts');
    await env.DB.prepare("insert into sessions (id, kind, device_name, created_at, last_seen_at, expires_at) values ('x', 'frame', 'x', 1, 1, 2)").run();
    await env.DB.prepare("insert into sessions (id, kind, device_name, created_at, last_seen_at, expires_at) values ('y', 'frame', 'y', 1, 1, 9999999999999)").run();
    await purgeExpiredAuth(getDb(env.DB), Date.now());
    const left = (await env.DB.prepare('select id from sessions').all<{ id: string }>()).results.map((r) => r.id);
    expect(left).toEqual(['y']);
  });
});
