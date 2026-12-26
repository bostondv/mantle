import { beforeEach, describe, expect, it } from 'vitest';
import { exports } from 'cloudflare:workers';
import type { Env } from '../src/env.ts';
import { createFront } from '../src/front/app.ts';
import { scopedCredential } from '../src/household/id.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { hmacHex, randomToken } from '../src/lib/crypto.ts';
import { loadExampleHousehold } from './household.ts';
import { env, frameSignedIn, frontFetch, HOME, PRODUCTION, signedInRequest, workerFetch } from './helpers.ts';

beforeEach(loadExampleHousehold);

async function mobileDevToken(memberId = 'morgan'): Promise<{ token: string; household_id: string; member_id: string }> {
  const res = await workerFetch('/api/auth/mobile/dev-signin', {
    method: 'POST',
    headers: { origin: 'capacitor://localhost', 'content-type': 'application/json' },
    body: JSON.stringify({ member_id: memberId }),
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
  expect(res.headers.get('vary')).toContain('Origin');
  return (await res.json()) as { token: string; household_id: string; member_id: string };
}

describe('Bearer session auth', () => {
  it('authenticates GET and non-GET requests from a trusted Capacitor origin', async () => {
    const auth = await mobileDevToken('morgan');
    expect(auth.household_id).toBe(HOME);
    expect(auth.member_id).toBe('morgan');
    expect(auth.token).toMatch(new RegExp(`^${HOME}\\.[0-9a-f]{16}\\.[0-9a-f]{64}$`));

    const me = await exports.default.fetch(
      new Request('http://localhost/api/auth/me', {
        headers: {
          authorization: `Bearer ${auth.token}`,
          origin: 'capacitor://localhost',
        },
      }),
    );
    expect(me.status).toBe(200);
    expect(me.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
    expect(await me.json()).toMatchObject({ kind: 'phone', member_id: 'morgan' });

    // Non-GET write with Bearer + trusted Capacitor origin succeeds without cookies
    const listRes = await exports.default.fetch(
      new Request('http://localhost/api/lists', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${auth.token}`,
          origin: 'capacitor://localhost',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Mobile List', kind: 'todo' }),
      }),
    );
    expect(listRes.status).toBe(201);
    expect(listRes.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
  });

  it('allows non-GET Bearer requests with no Origin (native Share Extension)', async () => {
    const auth = await mobileDevToken('morgan');
    const res = await exports.default.fetch(
      new Request('http://localhost/api/lists', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${auth.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Shared From Native', kind: 'shopping' }),
      }),
    );
    expect(res.status).toBe(201);
  });

  it('rejects non-GET Bearer requests from an untrusted Origin', async () => {
    const auth = await mobileDevToken('morgan');
    const res = await exports.default.fetch(
      new Request('http://localhost/api/lists', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${auth.token}`,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Evil' }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'bad_origin' });
  });

  it('gives Bearer precedence over a cookie and drops stale session cookies', async () => {
    const morgan = await signedInRequest('morgan');
    const jamie = await mobileDevToken('jamie');

    // Valid Jamie Bearer overrides valid Morgan cookie
    const res = await exports.default.fetch(
      new Request('http://localhost/api/auth/me', {
        headers: {
          cookie: morgan.cookie,
          authorization: `Bearer ${jamie.token}`,
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ member_id: 'jamie' });

    // Invalid Bearer must NOT silently fall back to Morgan cookie
    const bogus = await scopedCredential(HOME, randomToken(32), env.SESSION_KEY);
    const rejected = await exports.default.fetch(
      new Request('http://localhost/api/auth/me', {
        headers: {
          cookie: morgan.cookie,
          authorization: `Bearer ${bogus}`,
        },
      }),
    );
    expect(rejected.status).toBe(401);
  });

  it('does not allow cookie-only requests from Capacitor origin on non-GET writes', async () => {
    const morgan = await signedInRequest('morgan');
    const res = await exports.default.fetch(
      new Request('http://localhost/api/lists', {
        method: 'POST',
        headers: {
          cookie: morgan.cookie,
          origin: 'capacitor://localhost',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'No Bearer' }),
      }),
    );
    expect(res.status).toBe(403);
  });
});

describe('CORS preflight for Capacitor origins', () => {
  it('answers OPTIONS preflight for trusted native origins and blocks http://localhost in production', async () => {
    for (const origin of ['capacitor://localhost', 'https://localhost', 'http://localhost']) {
      const res = await exports.default.fetch(
        new Request('http://localhost/api/today', {
          method: 'OPTIONS',
          headers: { origin, 'access-control-request-method': 'POST' },
        }),
      );
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
      expect(res.headers.get('access-control-allow-methods')).toBe('GET, POST, PATCH, PUT, DELETE, OPTIONS');
      expect(res.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type, If-None-Match');
      expect(res.headers.get('access-control-max-age')).toBe('86400');
      expect(res.headers.get('vary')).toContain('Origin');
    }

    // Production allows capacitor://localhost & https://localhost, rejects http://localhost and evil origins
    const prodFront = frontFetch(PRODUCTION);
    const capRes = await prodFront(new Request('https://app.example/api/today', { method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } }));
    expect(capRes.status).toBe(204);
    expect(capRes.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');

    const httpLocal = await prodFront(new Request('https://app.example/api/today', { method: 'OPTIONS', headers: { origin: 'http://localhost' } }));
    expect(httpLocal.headers.get('access-control-allow-origin')).toBeNull();

    const evil = await prodFront(new Request('https://app.example/api/today', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('mobile auth one-time code exchange', () => {
  it('mints a single-use code via POST /api/auth/mobile/code and exchanges it once for a Bearer credential', async () => {
    const morgan = await signedInRequest('morgan');
    const codeRes = await morgan.post('/api/auth/mobile/code', {});
    expect(codeRes.status).toBe(200);
    const minted = (await codeRes.json()) as { code: string; expires_in: number; redirect_url: string };
    expect(minted.code).toMatch(/^[0-9a-f]{64}$/);
    expect(minted.expires_in).toBe(120);
    expect(minted.redirect_url).toBe(`app.mantle.mobile://auth/callback?code=${minted.code}`);

    // Exchange from Capacitor origin
    const exRes = await exports.default.fetch(
      new Request('http://localhost/api/auth/mobile/exchange', {
        method: 'POST',
        headers: {
          origin: 'capacitor://localhost',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: minted.code }),
      }),
    );
    expect(exRes.status).toBe(200);
    expect(exRes.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
    const exchanged = (await exRes.json()) as { token: string; household_id: string; member_id: string };
    expect(exchanged.household_id).toBe(HOME);
    expect(exchanged.member_id).toBe('morgan');
    expect(exchanged.token).toMatch(new RegExp(`^${HOME}\\.[0-9a-f]{16}\\.[0-9a-f]{64}$`));

    // Replay must fail (single-use)
    const replay = await exports.default.fetch(
      new Request('http://localhost/api/auth/mobile/exchange', {
        method: 'POST',
        headers: {
          origin: 'capacitor://localhost',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: minted.code }),
      }),
    );
    expect(replay.status).toBe(401);

    // Exchanged token authenticates real household requests
    const me = await exports.default.fetch(
      new Request('http://localhost/api/auth/me', {
        headers: { authorization: `Bearer ${exchanged.token}` },
      }),
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ kind: 'phone', member_id: 'morgan' });
  });

  it('redirects GET /auth/mobile/complete to app.mantle.mobile://auth/callback?code=... when signed in, and /signin when signed out', async () => {
    const anon = await workerFetch('/auth/mobile/complete');
    expect(anon.status).toBe(302);
    expect(anon.headers.get('location')).toBe('/signin?next=%2Fauth%2Fmobile%2Fcomplete');

    const morgan = await signedInRequest('morgan');
    const res = await morgan.get('/auth/mobile/complete');
    expect(res.status).toBe(302);
    const location = res.headers.get('location') ?? '';
    expect(location).toMatch(/^app\.mantle\.mobile:\/\/auth\/callback\?code=[0-9a-f]{64}$/);
    const code = new URL(location).searchParams.get('code')!;
    const ex = await workerFetch('/api/auth/mobile/exchange', {
      method: 'POST',
      headers: { origin: 'https://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    expect(ex.status).toBe(200);
  });

  it('refuses frame sessions and untrusted origins on mobile code / exchange endpoints', async () => {
    const frame = await frameSignedIn('Kitchen frame');
    expect((await frame.post('/api/auth/mobile/code', {})).status).toBe(401);

    const evilEx = await exports.default.fetch(
      new Request('http://localhost/api/auth/mobile/exchange', {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: JSON.stringify({ code: randomToken(32) }),
      }),
    );
    expect(evilEx.status).toBe(403);
  });

  it('rejects expired mobile auth codes from Lobby', async () => {
    const code = randomToken(32);
    const codeHash = await hmacHex(`mobilecode:${code}`, env.SESSION_KEY);
    await lobbyOf(env).mobileCodeCreate(codeHash, {
      token: 'unused',
      household_id: HOME,
      member_id: 'morgan',
      expires_at: Date.now() - 1000,
    });
    const res = await workerFetch('/api/auth/mobile/exchange', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    expect(res.status).toBe(401);
  });

  it('disables /api/auth/mobile/dev-signin outside ENV=local', async () => {
    const send = frontFetch(PRODUCTION);
    const res = await send(
      new Request('https://app.example/api/auth/mobile/dev-signin', {
        method: 'POST',
        headers: { origin: 'capacitor://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ member_id: 'morgan' }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it('allows /api/auth/mobile/dev-signin with default member when member_id is omitted', async () => {
    const res = await workerFetch('/api/auth/mobile/dev-signin', {
      method: 'POST',
      headers: { origin: 'capacitor://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; household_id: string; member_id: string };
    expect(body.household_id).toBe(HOME);
    expect(body.member_id).toBeTruthy();
  });
});

describe('universal links & android app links', () => {
  it('returns 404 when env vars are unset', async () => {
    expect((await workerFetch('/.well-known/apple-app-site-association')).status).toBe(404);
    expect((await workerFetch('/.well-known/assetlinks.json')).status).toBe(404);
  });

  it('serves apple-app-site-association and assetlinks.json when configured', async () => {
    const front = createFront({ fixedHousehold: HOME });
    const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
    const configured = {
      ...env,
      ...PRODUCTION,
      APPLE_APP_ID: 'TEAM123456.app.mantle.mobile',
      ANDROID_APP_PACKAGE: 'app.mantle.mobile',
      ANDROID_APP_SHA256: 'AA:BB:CC:DD, EE:FF:00:11',
    } as unknown as Env;

    const aasaRes = await front.fetch(new Request('https://app.example/.well-known/apple-app-site-association'), configured as never, ctx);
    expect(aasaRes.status).toBe(200);
    expect(aasaRes.headers.get('content-type')).toContain('application/json');
    expect(await aasaRes.json()).toEqual({
      applinks: {
        apps: [],
        details: [
          {
            appID: 'TEAM123456.app.mantle.mobile',
            paths: ['/auth/mobile-callback', '/recipes/add', '/join', '/pair/approve'],
          },
        ],
      },
    });

    const assetRes = await front.fetch(new Request('https://app.example/.well-known/assetlinks.json'), configured as never, ctx);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toContain('application/json');
    expect(await assetRes.json()).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'app.mantle.mobile',
          sha256_cert_fingerprints: ['AA:BB:CC:DD', 'EE:FF:00:11'],
        },
      },
    ]);
  });
});
