// APNs HTTP/2 push sender using pure WebCrypto (ES256 JWT from PKCS#8 .p8 key) and fetch.
// Zero Node-only dependencies; safe in Cloudflare Workers.
import type { Env } from '../env.ts';
import { toBase64Url } from '../lib/crypto.ts';

export interface ApnsPayload {
  title: string;
  body: string;
  path: string;
  collapseId?: string;
}

export interface ApnsResult {
  ok: boolean;
  status: number;
  /** True when Apple reports the token is permanently invalid and should be pruned. */
  invalidToken: boolean;
  reason?: string;
}

const TOKEN_CACHE_TTL_MS = 45 * 60_000;
const INVALID_REASONS = new Set(['Unregistered', 'BadDeviceToken', 'DeviceTokenNotForTopic']);

const jwtCache = new Map<string, { token: string; expiresAt: number }>();

/** Clears the cached APNs provider JWTs (used by tests). */
export function resetApnsJwtCache(): void {
  jwtCache.clear();
}

/** True when all required APNs credentials are present. */
export function apnsConfigured(
  env: Pick<Env, 'APNS_KEY_ID' | 'APNS_TEAM_ID' | 'APNS_PRIVATE_KEY' | 'APNS_BUNDLE_ID'>,
): boolean {
  return Boolean(env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_PRIVATE_KEY && env.APNS_BUNDLE_ID);
}

/** Decodes a PKCS#8 PEM private key (supporting literal `\n` escapes) into DER bytes. */
export function pemToPkcs8Bytes(pem: string): Uint8Array {
  const normalized = pem
    .replace(/\\n/g, '\n')
    .replace(/-{5}(?:BEGIN|END) [A-Z0-9 ]+-{5}/g, '')
    .replace(/\s+/g, '');
  const bin = atob(normalized);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Generates (or returns a cached) ES256 APNs provider JWT.
 * WebCrypto ECDSA signatures are raw IEEE P1363 (r || s), which matches JWS ES256 directly.
 */
export async function createApnsJwt(
  env: Pick<Env, 'APNS_KEY_ID' | 'APNS_TEAM_ID' | 'APNS_PRIVATE_KEY'>,
  now = Date.now(),
): Promise<string> {
  if (!env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_PRIVATE_KEY) {
    throw new Error('APNs credentials are not configured');
  }
  const cacheKey = `${env.APNS_KEY_ID}:${env.APNS_TEAM_ID}`;
  const cached = jwtCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.token;

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Bytes(env.APNS_PRIVATE_KEY),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const header = toBase64Url(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID }));
  const payload = toBase64Url(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(now / 1000) }));
  const signingInput = `${header}.${payload}`;

  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(signingInput),
  );
  const jwt = `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
  jwtCache.set(cacheKey, { token: jwt, expiresAt: now + TOKEN_CACHE_TTL_MS });
  return jwt;
}

/** Sends an alert notification to a single iOS device token via APNs. Never logs tokens or keys. */
export async function sendApnsPush(
  env: Pick<Env, 'APNS_KEY_ID' | 'APNS_TEAM_ID' | 'APNS_PRIVATE_KEY' | 'APNS_BUNDLE_ID' | 'APNS_SANDBOX'>,
  token: string,
  payload: ApnsPayload,
  opts: { now?: number; fetchImpl?: typeof fetch } = {},
): Promise<ApnsResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const jwt = await createApnsJwt(env, opts.now ?? Date.now());
  const host = env.APNS_SANDBOX === 'true' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  const url = `${host}/3/device/${encodeURIComponent(token)}`;

  const headers: Record<string, string> = {
    authorization: `bearer ${jwt}`,
    'apns-topic': env.APNS_BUNDLE_ID!,
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'content-type': 'application/json',
  };
  if (payload.collapseId) headers['apns-collapse-id'] = payload.collapseId.slice(0, 64);

  const body = JSON.stringify({
    aps: {
      alert: { title: payload.title, body: payload.body },
      sound: 'default',
    },
    path: payload.path,
  });

  const res = await fetchImpl(url, { method: 'POST', headers, body });
  if (res.ok) return { ok: true, status: res.status, invalidToken: false };

  let reason: string | undefined;
  try {
    const err = (await res.json()) as { reason?: unknown };
    if (typeof err?.reason === 'string') reason = err.reason;
  } catch {
    // non-JSON error body
  }
  const invalidToken = res.status === 410 || (reason !== undefined && INVALID_REASONS.has(reason));
  return { ok: false, status: res.status, invalidToken, reason };
}
