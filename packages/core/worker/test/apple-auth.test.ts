import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  APPLE_ISSUER,
  APPLE_JWKS_URL,
  APPLE_TOKEN_URL,
  AppleAuthError,
  appleExpectedAudiences,
  appleNativeConfigured,
  appleWebConfigured,
  clearAppleJwksCache,
  createAppleClientSecret,
  exchangeAppleCode,
  verifyAppleIdToken,
  type AppleJwks,
} from '../src/auth/apple.ts';
import { parseCredential } from '../src/household/id.ts';
import { fromBase64Url, hex, toBase64Url } from '../src/lib/crypto.ts';
import { env, frontFetch, HOME } from './helpers.ts';

const CLIENT_ID = 'fyi.getmantle.web';
const BUNDLE_ID = 'app.mantle.mobile';
const TEAM_ID = 'TEAMID1234';
const KEY_ID = 'KEYID56789';
const NOW = 1_800_000_000;

function derToPem(bytes: ArrayBuffer, label: string): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----`;
}

async function makeRsaKey(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = { ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey), kid, alg: 'RS256', use: 'sig' };
  return { priv: pair.privateKey, pub: pair.publicKey, jwk };
}

async function makeEcKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer;
  return { pem: derToPem(pkcs8, 'PRIVATE KEY'), pub: pair.publicKey };
}

async function signRs256(priv: CryptoKey, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'apple-k1' }) {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(claims));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, new TextEncoder().encode(`${h}.${p}`)));
  return `${h}.${p}.${toBase64Url(sig)}`;
}

async function sha256Hex(value: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

const baseClaims = {
  iss: APPLE_ISSUER,
  aud: BUNDLE_ID,
  exp: NOW + 600,
  iat: NOW - 10,
  sub: '001234.abcdef1234567890.1234',
  email: 'Morgan@example.com',
  email_verified: 'true',
  is_private_email: 'false',
  nonce: 'raw-nonce-1',
};

describe('apple config helpers', () => {
  it('checks web and native config flags', () => {
    expect(appleWebConfigured({})).toBe(false);
    expect(appleWebConfigured({ APPLE_CLIENT_ID: CLIENT_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID })).toBe(false);
    expect(
      appleWebConfigured({ APPLE_CLIENT_ID: CLIENT_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID, APPLE_PRIVATE_KEY: 'k' }),
    ).toBe(true);
    expect(appleNativeConfigured({})).toBe(false);
    expect(appleNativeConfigured({ APPLE_BUNDLE_ID: BUNDLE_ID })).toBe(true);
    expect(appleNativeConfigured({ APPLE_CLIENT_ID: CLIENT_ID })).toBe(true);
    expect(appleExpectedAudiences({ APPLE_BUNDLE_ID: BUNDLE_ID, APPLE_CLIENT_ID: CLIENT_ID })).toEqual([BUNDLE_ID, CLIENT_ID]);
  });
});

describe('createAppleClientSecret', () => {
  it('produces a valid ES256 JWT verifiable with the P-256 public key', async () => {
    const ec = await makeEcKey();
    const jwt = await createAppleClientSecret(
      { APPLE_CLIENT_ID: CLIENT_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID, APPLE_PRIVATE_KEY: ec.pem },
      NOW,
    );
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const header = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]!))) as Record<string, unknown>;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1]!))) as Record<string, unknown>;
    expect(header).toEqual({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' });
    expect(payload).toEqual({ iss: TEAM_ID, iat: NOW, exp: NOW + 300, aud: APPLE_ISSUER, sub: CLIENT_ID });
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      ec.pub,
      fromBase64Url(parts[2]!),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    expect(ok).toBe(true);
  });

  it('accepts escaped newlines in APPLE_PRIVATE_KEY and rejects missing config', async () => {
    const ec = await makeEcKey();
    const escaped = ec.pem.replace(/\n/g, '\\n');
    const jwt = await createAppleClientSecret(
      { APPLE_CLIENT_ID: CLIENT_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID, APPLE_PRIVATE_KEY: escaped },
      NOW,
    );
    expect(jwt.split('.')).toHaveLength(3);
    await expect(createAppleClientSecret({ APPLE_CLIENT_ID: CLIENT_ID }, NOW)).rejects.toBeInstanceOf(AppleAuthError);
  });
});

describe('verifyAppleIdToken', () => {
  let key: Awaited<ReturnType<typeof makeRsaKey>>;
  let other: Awaited<ReturnType<typeof makeRsaKey>>;
  let jwks: AppleJwks;

  beforeAll(async () => {
    key = await makeRsaKey('apple-k1');
    other = await makeRsaKey('apple-k1');
    jwks = { keys: [key.jwk] };
  });

  const verify = (token: string, opts: Partial<Parameters<typeof verifyAppleIdToken>[1]> = {}) =>
    verifyAppleIdToken(token, {
      expectedAudiences: [BUNDLE_ID, CLIENT_ID],
      now: NOW,
      fetchJwks: async () => jwks,
      ...opts,
    });

  it('accepts a valid token with boolean or string flags and lowercases email', async () => {
    const res1 = await verify(await signRs256(key.priv, baseClaims), { expectedNonce: 'raw-nonce-1' });
    expect(res1).toEqual({
      sub: baseClaims.sub,
      email: 'morgan@example.com',
      emailVerified: true,
      isPrivateEmail: false,
    });

    const res2 = await verify(
      await signRs256(key.priv, {
        ...baseClaims,
        aud: CLIENT_ID,
        email_verified: true,
        is_private_email: 'true',
      }),
    );
    expect(res2.isPrivateEmail).toBe(true);
    expect(res2.emailVerified).toBe(true);
  });

  it('accepts a SHA-256 hex nonce digest matching the expected raw nonce (native iOS pattern)', async () => {
    const digest = await sha256Hex('ios-raw-nonce');
    const token = await signRs256(key.priv, { ...baseClaims, nonce: digest });
    const verified = await verify(token, { expectedNonce: 'ios-raw-nonce' });
    expect(verified.email).toBe('morgan@example.com');
  });

  it.each([
    ['wrong issuer', { iss: 'https://evil.example' }],
    ['wrong audience', { aud: 'com.other.app' }],
    ['expired', { exp: NOW - 1 }],
    ['exp equals now', { exp: NOW }],
    ['issued in the future', { iat: NOW + 3600 }],
    ['unverified email (false)', { email_verified: false }],
    ['unverified email ("false")', { email_verified: 'false' }],
    ['missing email_verified', { email_verified: undefined }],
    ['missing email', { email: undefined }],
    ['missing sub', { sub: undefined }],
  ])('rejects %s', async (_label, patch) => {
    await expect(verify(await signRs256(key.priv, { ...baseClaims, ...patch }))).rejects.toBeInstanceOf(AppleAuthError);
  });

  it('rejects wrong or missing nonce when expected', async () => {
    await expect(verify(await signRs256(key.priv, baseClaims), { expectedNonce: 'different-nonce' })).rejects.toThrow('nonce');
    await expect(verify(await signRs256(key.priv, { ...baseClaims, nonce: undefined }), { expectedNonce: 'raw-nonce-1' })).rejects.toThrow('nonce');
  });

  it('rejects tampered signature, wrong key, unknown kid, alg none, and malformed JWT', async () => {
    await expect(verify(await signRs256(other.priv, baseClaims))).rejects.toThrow('signature');
    await expect(verify(await signRs256(key.priv, baseClaims, { alg: 'RS256', kid: 'unknown' }))).rejects.toThrow('unknown_key');
    await expect(verify(await signRs256(key.priv, baseClaims, { alg: 'none', kid: 'apple-k1' }))).rejects.toThrow('alg');
    await expect(verify('only.two')).rejects.toThrow('malformed');
    await expect(verify('!!.@@.##')).rejects.toThrow('malformed');
    const valid = await signRs256(key.priv, baseClaims);
    const [h, , s] = valid.split('.');
    const forged = `${h}.${toBase64Url(JSON.stringify({ ...baseClaims, email: 'jamie@example.com' }))}.${s}`;
    await expect(verify(forged)).rejects.toThrow('signature');
  });
});

describe('exchangeAppleCode', () => {
  it('posts authorization_code with a signed ES256 client_secret and throws on non-2xx', async () => {
    const ec = await makeEcKey();
    const appleEnv = { APPLE_CLIENT_ID: CLIENT_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID, APPLE_PRIVATE_KEY: ec.pem };
    let seenUrl = '';
    let seenBody = '';
    const fetchOk = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenBody = String(init?.body ?? '');
      return Response.json({ id_token: 'abc.def.ghi', access_token: 'tok' });
    }) as typeof fetch;
    const out = await exchangeAppleCode(appleEnv, { code: 'auth-code', redirectUri: 'https://app.example/api/auth/apple/callback', fetchImpl: fetchOk, now: NOW });
    expect(seenUrl).toBe(APPLE_TOKEN_URL);
    const form = new URLSearchParams(seenBody);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('client_id')).toBe(CLIENT_ID);
    expect(form.get('code')).toBe('auth-code');
    expect(form.get('redirect_uri')).toBe('https://app.example/api/auth/apple/callback');
    expect(form.get('client_secret')?.split('.')).toHaveLength(3);
    expect(out.id_token).toBe('abc.def.ghi');

    const fetchFail = (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as typeof fetch;
    await expect(exchangeAppleCode(appleEnv, { code: 'bad', redirectUri: 'https://app.example/cb', fetchImpl: fetchFail, now: NOW })).rejects.toBeInstanceOf(
      AppleAuthError,
    );
  });
});

describe('apple auth routes', () => {
  let rsa: Awaited<ReturnType<typeof makeRsaKey>>;
  let ec: Awaited<ReturnType<typeof makeEcKey>>;

  beforeAll(async () => {
    rsa = await makeRsaKey('route-k1');
    ec = await makeEcKey();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearAppleJwksCache();
  });

  it('hides Apple button and 404s all Apple endpoints when unconfigured', async () => {
    const unconfigured = frontFetch({
      ENV: 'production',
      IDENTITY_PROVIDER: 'google',
      MAILER: 'none',
      APPLE_CLIENT_ID: '',
      APPLE_BUNDLE_ID: '',
      APPLE_TEAM_ID: '',
      APPLE_KEY_ID: '',
      APPLE_PRIVATE_KEY: '',
    });
    const signinRes = await unconfigured(new Request('https://app.example/signin'));
    expect(signinRes.status).toBe(200);
    const html = await signinRes.text();
    expect(html).not.toContain('Continue with Apple');
    expect((await unconfigured(new Request('https://app.example/api/auth/apple/start'))).status).toBe(404);
    expect(
      (
        await unconfigured(
          new Request('https://app.example/api/auth/apple/callback', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: 'state=x&code=y',
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await unconfigured(
          new Request('https://app.example/api/auth/apple/native', {
            method: 'POST',
            headers: { origin: 'https://app.example', 'content-type': 'application/json' },
            body: JSON.stringify({ identity_token: 'mock:morgan@example.com' }),
          }),
        )
      ).status,
    ).toBe(404);
  });

  it('renders Continue with Apple on /signin when web configured and sets cross-site flow cookie on start', async () => {
    const apple = frontFetch({
      ENV: 'production',
      IDENTITY_PROVIDER: 'google',
      MAILER: 'none',
      APPLE_CLIENT_ID: CLIENT_ID,
      APPLE_TEAM_ID: TEAM_ID,
      APPLE_KEY_ID: KEY_ID,
      APPLE_PRIVATE_KEY: ec.pem,
    });
    const html = await (await apple(new Request('https://app.example/signin'))).text();
    expect(html).toContain('Continue with Apple');
    expect(html).toContain('/api/auth/apple/start?next=%2F');

    const start = await apple(new Request('https://app.example/api/auth/apple/start?next=%2Fchores'));
    expect(start.status).toBe(302);
    const loc = new URL(start.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://appleid.apple.com/auth/authorize');
    expect(loc.searchParams.get('response_type')).toBe('code');
    expect(loc.searchParams.get('response_mode')).toBe('form_post');
    expect(loc.searchParams.get('scope')).toBe('name email');
    expect(loc.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(loc.searchParams.get('redirect_uri')).toBe('https://app.example/api/auth/apple/callback');
    const setCookie = start.headers.get('set-cookie')!;
    expect(setCookie).toContain('__Host-apple_oauth=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=None');
  });

  it('callback rejects missing, wrong, or tampered state cookies', async () => {
    const apple = frontFetch({
      ENV: 'production',
      APPLE_CLIENT_ID: CLIENT_ID,
      APPLE_TEAM_ID: TEAM_ID,
      APPLE_KEY_ID: KEY_ID,
      APPLE_PRIVATE_KEY: ec.pem,
    });
    const start = await apple(new Request('https://app.example/api/auth/apple/start'));
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;

    for (const [body, c] of [
      [`state=${state}&code=x`, undefined],
      ['state=wrong&code=x', cookie],
      [`state=${state}&code=x`, cookie.slice(0, -2) + 'aa'],
    ] as const) {
      const res = await apple(
        new Request('https://app.example/api/auth/apple/callback', {
          method: 'POST',
          headers: { origin: 'https://appleid.apple.com', 'content-type': 'application/x-www-form-urlencoded', ...(c ? { cookie: c } : {}) },
          body,
        }),
      );
      expect([res.status, res.headers.get('location')]).toEqual([302, '/signin?error=apple']);
    }
  });

  it('callback exchanges code, verifies RS256 ID token + nonce, and sets session cookie', async () => {
    const apple = frontFetch({
      ENV: 'production',
      IDENTITY_PROVIDER: 'google',
      MAILER: 'none',
      APPLE_CLIENT_ID: CLIENT_ID,
      APPLE_TEAM_ID: TEAM_ID,
      APPLE_KEY_ID: KEY_ID,
      APPLE_PRIVATE_KEY: ec.pem,
    });
    const start = await apple(new Request('https://app.example/api/auth/apple/start?next=%2Fchores'));
    const loc = new URL(start.headers.get('location')!);
    const state = loc.searchParams.get('state')!;
    const nonce = loc.searchParams.get('nonce')!;
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    const nowSec = Math.floor(Date.now() / 1000);
    const idToken = await signRs256(
      rsa.priv,
      {
        iss: APPLE_ISSUER,
        aud: CLIENT_ID,
        iat: nowSec - 5,
        exp: nowSec + 600,
        sub: 'apple-user-morgan',
        email: 'morgan@example.com',
        email_verified: 'true',
        nonce,
      },
      { alg: 'RS256', kid: 'route-k1' },
    );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === APPLE_TOKEN_URL) return Response.json({ id_token: idToken });
      if (url === APPLE_JWKS_URL) return Response.json({ keys: [rsa.jwk] });
      throw new Error(`unexpected fetch: ${url}`);
    });

    const cb = await apple(
      new Request('https://app.example/api/auth/apple/callback', {
        method: 'POST',
        headers: { origin: 'https://appleid.apple.com', 'content-type': 'application/x-www-form-urlencoded', cookie },
        body: new URLSearchParams({ state, code: 'apple-auth-code' }).toString(),
      }),
    );
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/chores');
    const cookies = cb.headers.getSetCookie().join('; ');
    expect(cookies).toContain('__Host-session=');
  });

  it('POST /api/auth/apple/native verifies a real RS256 token, returns a valid Bearer credential, and rejects invalid/unknown tokens', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === APPLE_JWKS_URL) return Response.json({ keys: [rsa.jwk] });
      throw new Error(`unexpected fetch: ${String(input)}`);
    });

    const native = frontFetch({ ENV: 'local', APPLE_BUNDLE_ID: BUNDLE_ID, APPLE_CLIENT_ID: CLIENT_ID });
    const nowSec = Math.floor(Date.now() / 1000);
    const rawNonce = 'native-nonce-123';
    const validToken = await signRs256(
      rsa.priv,
      {
        iss: APPLE_ISSUER,
        aud: BUNDLE_ID,
        iat: nowSec - 5,
        exp: nowSec + 600,
        sub: 'apple-user-morgan',
        email: 'morgan@example.com',
        email_verified: true,
        nonce: await sha256Hex(rawNonce),
      },
      { alg: 'RS256', kid: 'route-k1' },
    );

    // CORS preflight from Capacitor origin
    const preflight = await native(
      new Request('http://localhost/api/auth/apple/native', {
        method: 'OPTIONS',
        headers: { origin: 'capacitor://localhost' },
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');

    // Valid native sign-in
    const okRes = await native(
      new Request('http://localhost/api/auth/apple/native', {
        method: 'POST',
        headers: { origin: 'capacitor://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ identity_token: validToken, nonce: rawNonce, device_name: 'Morgan iPhone' }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
    const okBody = (await okRes.json()) as { token: string; household_id: string; member_id: string };
    expect(okBody.household_id).toBe(HOME);
    expect(okBody.member_id).toBe('morgan');
    const parsed = await parseCredential(okBody.token, env.SESSION_KEY);
    expect(parsed?.id).toBe(HOME);
    expect(parsed?.token.length).toBeGreaterThan(32);

    // Unknown household email
    const strangerToken = await signRs256(
      rsa.priv,
      {
        iss: APPLE_ISSUER,
        aud: BUNDLE_ID,
        iat: nowSec - 5,
        exp: nowSec + 600,
        sub: 'apple-user-stranger',
        email: 'stranger@example.com',
        email_verified: true,
      },
      { alg: 'RS256', kid: 'route-k1' },
    );
    const strangerRes = await native(
      new Request('http://localhost/api/auth/apple/native', {
        method: 'POST',
        headers: { origin: 'https://localhost', 'content-type': 'application/json' },
        body: JSON.stringify({ identity_token: strangerToken }),
      }),
    );
    expect(strangerRes.status).toBe(403);
    expect(await strangerRes.json()).toEqual({ error: 'not_allowed' });

    // Invalid token
    const badRes = await native(
      new Request('http://localhost/api/auth/apple/native', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identity_token: 'not.a.valid.jwt' }),
      }),
    );
    expect(badRes.status).toBe(401);
    expect(await badRes.json()).toEqual({ error: 'invalid_token' });

    // Mock token works in ENV=local
    const localMock = await native(
      new Request('http://localhost/api/auth/apple/native', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identity_token: 'mock:morgan@example.com' }),
      }),
    );
    expect(localMock.status).toBe(200);

    // Mock token FAILS CLOSED outside ENV=local
    const prod = frontFetch({ ENV: 'production', APPLE_BUNDLE_ID: BUNDLE_ID });
    const prodMock = await prod(
      new Request('https://app.example/api/auth/apple/native', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identity_token: 'mock:morgan@example.com' }),
      }),
    );
    expect(prodMock.status).toBe(401);
  });

  it('mobile=1 routes /signin, Google start, and Apple start through /auth/mobile/complete', async () => {
    const web = frontFetch({
      ENV: 'production',
      IDENTITY_PROVIDER: 'google',
      GOOGLE_CLIENT_ID: 'g-client',
      GOOGLE_CLIENT_SECRET: 'g-secret',
      MAILER: 'resend',
      EMAIL_API_KEY: 're_test',
      EMAIL_FROM: 'Mantle <sign-in@example.com>',
      APPLE_CLIENT_ID: CLIENT_ID,
      APPLE_TEAM_ID: TEAM_ID,
      APPLE_KEY_ID: KEY_ID,
      APPLE_PRIVATE_KEY: ec.pem,
    });
    const html = await (await web(new Request('https://app.example/signin?mobile=1'))).text();
    const encoded = encodeURIComponent('/auth/mobile/complete');
    expect(html).toContain(`name="next" value="/auth/mobile/complete"`);
    expect(html).toContain(`/api/auth/apple/start?next=${encoded}`);
    expect(html).toContain(`/api/auth/google/start?next=${encoded}`);

    // Google start with ?mobile=1 carries /auth/mobile/complete inside the signed OAuth cookie
    const gStart = await web(new Request('https://app.example/api/auth/google/start?mobile=1'));
    expect(gStart.status).toBe(302);
    expect(decodeURIComponent(decodeURIComponent(gStart.headers.get('set-cookie') ?? ''))).toContain('/auth/mobile/complete');

    // Apple start with ?mobile=1 carries /auth/mobile/complete inside the signed Apple OAuth cookie
    const aStart = await web(new Request('https://app.example/api/auth/apple/start?mobile=1'));
    expect(aStart.status).toBe(302);
    expect(decodeURIComponent(decodeURIComponent(aStart.headers.get('set-cookie') ?? ''))).toContain('/auth/mobile/complete');

    // Apple callback with mobile=1 cookie redirects to /auth/mobile/complete
    const aLoc = new URL(aStart.headers.get('location')!);
    const aState = aLoc.searchParams.get('state')!;
    const aNonce = aLoc.searchParams.get('nonce')!;
    const aCookie = aStart.headers.get('set-cookie')!.split(';')[0]!;
    const nowSec = Math.floor(Date.now() / 1000);
    const idToken = await signRs256(
      rsa.priv,
      {
        iss: APPLE_ISSUER,
        aud: CLIENT_ID,
        iat: nowSec - 5,
        exp: nowSec + 600,
        sub: 'apple-user-morgan',
        email: 'morgan@example.com',
        email_verified: true,
        nonce: aNonce,
      },
      { alg: 'RS256', kid: 'route-k1' },
    );
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === APPLE_TOKEN_URL) return Response.json({ id_token: idToken });
      if (url === APPLE_JWKS_URL) return Response.json({ keys: [rsa.jwk] });
      throw new Error(`unexpected fetch: ${url}`);
    });
    const aCb = await web(
      new Request('https://app.example/api/auth/apple/callback', {
        method: 'POST',
        headers: { origin: 'https://appleid.apple.com', 'content-type': 'application/x-www-form-urlencoded', cookie: aCookie },
        body: new URLSearchParams({ state: aState, code: 'mobile-code' }).toString(),
      }),
    );
    expect([aCb.status, aCb.headers.get('location')]).toEqual([302, '/auth/mobile/complete']);
  });
});
