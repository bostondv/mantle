import { beforeAll, describe, expect, it } from 'vitest';
import { GoogleIdentityProvider, IdTokenError, verifyGoogleIdToken, type Jwks } from '../src/providers/google-identity.ts';
import { pkceChallenge, toBase64Url } from '../src/lib/crypto.ts';
import { frontFetch } from './helpers.ts';

const CLIENT = 'client-123.apps.googleusercontent.com';
const NOW = 1_800_000_000;

async function makeKey(kid: string) {
  const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = { ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey), kid, alg: 'RS256', use: 'sig' };
  return { priv: pair.privateKey, jwk };
}

async function sign(priv: CryptoKey, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1' }) {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(claims));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, new TextEncoder().encode(`${h}.${p}`)));
  return `${h}.${p}.${toBase64Url(sig)}`;
}

const good = { iss: 'https://accounts.google.com', aud: CLIENT, exp: NOW + 600, iat: NOW - 10, nonce: 'n1', email: 'Morgan@example.com', email_verified: true };

describe('google id token verification', () => {
  let key: Awaited<ReturnType<typeof makeKey>>;
  let other: Awaited<ReturnType<typeof makeKey>>;
  let jwks: Jwks;
  beforeAll(async () => {
    key = await makeKey('k1');
    other = await makeKey('k1');
    jwks = { keys: [key.jwk] };
  });
  const verify = (token: string, o: Partial<{ nonce: string; now: number }> = {}) =>
    verifyGoogleIdToken(token, { jwks, clientId: CLIENT, nonce: o.nonce ?? 'n1', now: o.now ?? NOW });

  it('accepts a valid token and lower-cases the email', async () => {
    expect(await verify(await sign(key.priv, good))).toEqual({ email: 'morgan@example.com' });
    expect(await verify(await sign(key.priv, { ...good, iss: 'accounts.google.com' }))).toEqual({ email: 'morgan@example.com' });
  });

  it.each([
    ['wrong audience', { aud: 'someone-else' }],
    ['wrong issuer', { iss: 'https://evil.example' }],
    ['expired', { exp: NOW - 120 }],
    ['issued in the future', { iat: NOW + 3600 }],
    ['wrong nonce', { nonce: 'other' }],
    ['unverified email', { email_verified: false }],
    ['missing email', { email: undefined }],
  ])('rejects %s', async (_name, patch) => {
    await expect(verify(await sign(key.priv, { ...good, ...patch }))).rejects.toBeInstanceOf(IdTokenError);
  });

  it('returns any verified address: who may sign in is the directory\'s decision, not the token\'s', async () => {
    expect(await verify(await sign(key.priv, { ...good, email: 'stranger@example.com' }))).toEqual({ email: 'stranger@example.com' });
  });

  it('rejects a bad signature, unknown key id, alg none and garbage', async () => {
    await expect(verify(await sign(other.priv, good))).rejects.toThrow('signature');
    await expect(verify(await sign(key.priv, good, { alg: 'RS256', kid: 'zzz' }))).rejects.toThrow('unknown key');
    await expect(verify(await sign(key.priv, good, { alg: 'none', kid: 'k1' }))).rejects.toThrow('alg');
    await expect(verify('a.b')).rejects.toThrow('malformed');
    await expect(verify('!!.@@.##')).rejects.toBeInstanceOf(IdTokenError);
    const t = await sign(key.priv, good);
    const [h, , s] = t.split('.');
    const forged = `${h}.${toBase64Url(JSON.stringify({ ...good, email: 'jamie@example.com' }))}.${s}`;
    await expect(verify(forged)).rejects.toThrow('signature');
  });
});

describe('GoogleIdentityProvider', () => {
  it('builds an authorization-code + PKCE URL with state and nonce', async () => {
    const p = new GoogleIdentityProvider({ clientId: CLIENT, clientSecret: 's' });
    const url = new URL(p.authorizeUrl({ state: 'st', nonce: 'no', codeChallenge: await pkceChallenge('verifier'), redirectUri: 'https://home.example/api/auth/google/callback' })!);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const q = url.searchParams;
    expect([q.get('response_type'), q.get('code_challenge_method'), q.get('state'), q.get('nonce'), q.get('client_id')]).toEqual(['code', 'S256', 'st', 'no', CLIENT]);
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.allowsDevSignIn()).toBe(false);
  });

  it('exchanges the code (sending the PKCE verifier) and verifies the token, with no network', async () => {
    const key = await makeKey('k9');
    const idToken = await sign(key.priv, { ...good, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000) }, { alg: 'RS256', kid: 'k9' });
    const calls: { url: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body ?? '') });
      return url.includes('/token') ? Response.json({ id_token: idToken }) : Response.json({ keys: [key.jwk] });
    }) as unknown as typeof fetch;
    const p = new GoogleIdentityProvider({ clientId: CLIENT, clientSecret: 'shh', fetch: fakeFetch });
    const out = await p.exchangeCode({ code: 'abc', codeVerifier: 'ver', redirectUri: 'https://home.example/cb', nonce: 'n1' });
    expect(out).toEqual({ email: 'morgan@example.com' });
    const tokenBody = new URLSearchParams(calls[0]!.body);
    expect([tokenBody.get('code_verifier'), tokenBody.get('grant_type'), tokenBody.get('code')]).toEqual(['ver', 'authorization_code', 'abc']);
    await expect(p.exchangeCode({ code: 'abc', codeVerifier: 'ver', redirectUri: 'x', nonce: 'wrong' })).rejects.toThrow('nonce');
  });
});

describe('google routes', () => {
  // the front with Google sign-in configured (the test Worker's own bindings have none)
  const google = frontFetch({ IDENTITY_PROVIDER: 'google', GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: 's' });
  const run = (path: string, cookie?: string) => google(new Request(`http://localhost${path}`, { headers: cookie ? { cookie } : {} }));

  it('start redirects to Google with PKCE/state/nonce and a signed HttpOnly cookie; the sign-in page offers the button', async () => {
    const res = await run('/api/auth/google/start');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.host).toBe('accounts.google.com');
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
    expect(loc.searchParams.get('redirect_uri')).toBe('http://localhost/api/auth/google/callback');
    const set = res.headers.get('set-cookie')!;
    expect(set).toContain('HttpOnly');
    expect(set).toContain('SameSite=Lax');
    const page = await (await run('/signin')).text();
    expect(page).toContain('Continue with Google');
    expect(page).not.toContain('Sign in as');
  });

  it('hides Google sign-in and 404s start when OAuth client credentials are not configured', async () => {
    const unconfigured = frontFetch({ IDENTITY_PROVIDER: 'google', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
    const page = await (await unconfigured(new Request('http://localhost/signin'))).text();
    expect(page).not.toContain('Continue with Google');
    expect((await unconfigured(new Request('http://localhost/api/auth/google/start'))).status).toBe(404);
    expect((await unconfigured(new Request('http://localhost/api/auth/google/callback?state=x&code=y'))).status).toBe(404);
  });

  it('callback with a missing cookie, wrong state or tampered cookie sends you back to sign-in', async () => {
    const start = await run('/api/auth/google/start');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
    for (const [q, c] of [[`?state=${state}&code=x`, undefined], ['?state=wrong&code=x', cookie], [`?state=${state}&code=x`, cookie.slice(0, -2) + 'aa']] as const) {
      const res = await run(`/api/auth/google/callback${q}`, c);
      expect([res.status, res.headers.get('location')]).toEqual([302, '/signin?error=google']);
      expect(res.headers.get('set-cookie') ?? '').not.toMatch(/^session=[0-9a-f]/);
    }
  });
});
