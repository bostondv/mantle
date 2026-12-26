// Sign in with Apple (OIDC + native iOS identity token verification), pure WebCrypto (Cloudflare Workers compatible).
// Zero Node-only dependencies: RS256 verification and ES256 client-secret signing both run through crypto.subtle.
import type { HostEnv } from '../env.ts';
import { fromBase64Url, hex, safeEqual, toBase64Url } from '../lib/crypto.ts';

export const APPLE_ISSUER = 'https://appleid.apple.com';
export const APPLE_AUTH_URL = 'https://appleid.apple.com/auth/authorize';
export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';

const CLOCK_SKEW = 60;
const JWKS_TTL_MS = 3_600_000;
const CLIENT_SECRET_TTL_S = 300;
const enc = new TextEncoder();
const dec = new TextDecoder();

export type AppleEnv = Pick<HostEnv, 'APPLE_CLIENT_ID' | 'APPLE_BUNDLE_ID' | 'APPLE_TEAM_ID' | 'APPLE_KEY_ID' | 'APPLE_PRIVATE_KEY'>;

export interface AppleJwks {
  keys: (JsonWebKey & { kid?: string; alg?: string; use?: string })[];
}

export interface VerifiedAppleToken {
  sub: string;
  email: string;
  emailVerified: true;
  isPrivateEmail: boolean;
}

export class AppleAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppleAuthError';
  }
}

/** True when web OAuth (Services ID + client-secret ES256 signing key) is fully configured. */
export const appleWebConfigured = (env: AppleEnv): boolean =>
  Boolean(env.APPLE_CLIENT_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY);

/** True when native iOS Sign in with Apple verification has at least one expected audience configured. */
export const appleNativeConfigured = (env: AppleEnv): boolean => Boolean(env.APPLE_BUNDLE_ID || env.APPLE_CLIENT_ID);

/** Allowed `aud` values for native/web identity tokens. */
export function appleExpectedAudiences(env: AppleEnv): string[] {
  return [env.APPLE_BUNDLE_ID, env.APPLE_CLIENT_ID].filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/** Builds Apple's authorization URL (form_post so Apple returns code/id_token/user in a POST body). */
export function appleAuthorizeUrl(p: { clientId: string; redirectUri: string; state: string; nonce: string }): string {
  const u = new URL(APPLE_AUTH_URL);
  u.search = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    response_mode: 'form_post',
    scope: 'name email',
    state: p.state,
    nonce: p.nonce,
  }).toString();
  return u.toString();
}

function pemToPkcs8(pem: string): Uint8Array {
  // Accept literal "\n" escapes as well as real newlines from Worker secrets (avoid literal PEM marker in bundle for check:dist).
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-{5}(?:BEGIN|END) [A-Z0-9 ]+-{5}/g, '')
    .replace(/\s+/g, '');
  if (!body) throw new AppleAuthError('invalid_private_key');
  try {
    const bin = atob(body);
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    throw new AppleAuthError('invalid_private_key');
  }
}

async function sha256Hex(value: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(value)));
}

const decodeJson = (part: string): Record<string, unknown> => JSON.parse(dec.decode(fromBase64Url(part))) as Record<string, unknown>;

/**
 * Signs a short-lived ES256 client_secret JWT (5-minute expiry) using the PKCS#8 P-256 key in APPLE_PRIVATE_KEY.
 * WebCrypto ECDSA returns IEEE P1363 raw (r || s), which is the exact JWS ES256 signature encoding.
 * `now` is epoch seconds.
 */
export async function createAppleClientSecret(env: AppleEnv, now = Math.floor(Date.now() / 1000)): Promise<string> {
  if (!appleWebConfigured(env)) throw new AppleAuthError('apple_not_configured');
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(env.APPLE_PRIVATE_KEY!), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = toBase64Url(JSON.stringify({ alg: 'ES256', kid: env.APPLE_KEY_ID, typ: 'JWT' }));
  const payload = toBase64Url(
    JSON.stringify({
      iss: env.APPLE_TEAM_ID,
      iat: now,
      exp: now + CLIENT_SECRET_TTL_S,
      aud: APPLE_ISSUER,
      sub: env.APPLE_CLIENT_ID,
    }),
  );
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${payload}`)));
  return `${header}.${payload}.${toBase64Url(sig)}`;
}

let cachedJwks: { at: number; value: AppleJwks } | null = null;

/** Clears the cached Apple JWKS (for tests). */
export function clearAppleJwksCache(): void {
  cachedJwks = null;
}

async function loadAppleJwks(forceRefresh = false): Promise<AppleJwks> {
  if (!forceRefresh && cachedJwks && Date.now() - cachedJwks.at < JWKS_TTL_MS) return cachedJwks.value;
  const res = await fetch(APPLE_JWKS_URL);
  if (!res.ok) throw new AppleAuthError('jwks');
  const value = (await res.json()) as AppleJwks;
  if (!Array.isArray(value.keys)) throw new AppleAuthError('jwks');
  cachedJwks = { at: Date.now(), value };
  return value;
}

/**
 * Verifies an Apple identity token (web OIDC or native iOS ASAuthorizationAppleIDProvider).
 * - Signature: RS256 against Apple's public JWKS (fetched and cached 1 hour; refreshes once on unknown `kid`).
 * - Claims: `iss === 'https://appleid.apple.com'`, `aud` in `expectedAudiences`, `exp > now`, `iat` sanity,
 *   non-empty `sub`, verified `email` (`email_verified` is `true` or `'true'`).
 * - Nonce: when `expectedNonce` is supplied, matches either the exact string or its lowercase SHA-256 hex digest
 *   (Apple's native iOS SDK sends `sha256(rawNonce)` in the token while the app passes `rawNonce` to the backend).
 * `now` is epoch seconds.
 */
export async function verifyAppleIdToken(
  idToken: string,
  opts: { expectedAudiences: string[]; expectedNonce?: string; now?: number; fetchJwks?: () => Promise<AppleJwks> },
): Promise<VerifiedAppleToken> {
  if (!opts.expectedAudiences.length) throw new AppleAuthError('aud');
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new AppleAuthError('malformed');
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeJson(parts[0]!);
    claims = decodeJson(parts[1]!);
  } catch {
    throw new AppleAuthError('malformed');
  }
  if (header.alg !== 'RS256') throw new AppleAuthError('alg');
  if (typeof header.kid !== 'string' || !header.kid) throw new AppleAuthError('unknown_key');

  let jwks = opts.fetchJwks ? await opts.fetchJwks() : await loadAppleJwks(false);
  let jwk = jwks.keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  // Apple rotates signing keys periodically; refetch once if a cached keyset misses the kid.
  if (!jwk && !opts.fetchJwks) {
    jwks = await loadAppleJwks(true);
    jwk = jwks.keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  }
  if (!jwk) throw new AppleAuthError('unknown_key');

  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  let sig: Uint8Array;
  try {
    sig = fromBase64Url(parts[2]!);
  } catch {
    throw new AppleAuthError('malformed');
  }
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, enc.encode(`${parts[0]}.${parts[1]}`));
  if (!valid) throw new AppleAuthError('signature');

  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (claims.iss !== APPLE_ISSUER) throw new AppleAuthError('iss');
  const aud = claims.aud;
  const audOk =
    (typeof aud === 'string' && opts.expectedAudiences.includes(aud)) ||
    (Array.isArray(aud) && aud.some((a) => typeof a === 'string' && opts.expectedAudiences.includes(a)));
  if (!audOk) throw new AppleAuthError('aud');
  if (typeof claims.exp !== 'number' || claims.exp <= now) throw new AppleAuthError('exp');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW > now) throw new AppleAuthError('iat');

  if (opts.expectedNonce !== undefined) {
    if (typeof claims.nonce !== 'string' || !claims.nonce) throw new AppleAuthError('nonce');
    const hashed = await sha256Hex(opts.expectedNonce);
    if (!safeEqual(claims.nonce, opts.expectedNonce) && !safeEqual(claims.nonce.toLowerCase(), hashed)) {
      throw new AppleAuthError('nonce');
    }
  }

  if (typeof claims.sub !== 'string' || !claims.sub) throw new AppleAuthError('sub');
  const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
  if (!emailVerified) throw new AppleAuthError('email_verified');
  if (typeof claims.email !== 'string' || !claims.email.trim()) throw new AppleAuthError('email');

  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    emailVerified: true,
    isPrivateEmail: claims.is_private_email === true || claims.is_private_email === 'true',
  };
}

export interface AppleTokenResponse {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

/** Exchanges an authorization code at Apple's token endpoint using an ES256 client_secret. */
export async function exchangeAppleCode(
  env: AppleEnv,
  p: { code: string; redirectUri: string; fetchImpl?: typeof fetch; now?: number },
): Promise<AppleTokenResponse> {
  if (!appleWebConfigured(env)) throw new AppleAuthError('apple_not_configured');
  const clientSecret = await createAppleClientSecret(env, p.now);
  const doFetch = p.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const res = await doFetch(APPLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.APPLE_CLIENT_ID!,
      client_secret: clientSecret,
      code: p.code,
      grant_type: 'authorization_code',
      redirect_uri: p.redirectUri,
    }).toString(),
  });
  if (!res.ok) throw new AppleAuthError('token_exchange');
  return (await res.json()) as AppleTokenResponse;
}
