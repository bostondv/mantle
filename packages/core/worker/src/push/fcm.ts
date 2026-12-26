// FCM HTTP v1 push sender using pure WebCrypto (RS256 service-account OAuth2 JWT assertion) and fetch.
// Zero Node-only dependencies; safe in Cloudflare Workers.
import type { Env } from '../env.ts';
import { toBase64Url } from '../lib/crypto.ts';
import { pemToPkcs8Bytes } from './apns.ts';

export interface FcmPayload {
  title: string;
  body: string;
  path: string;
  collapseId?: string;
}

export interface FcmResult {
  ok: boolean;
  status: number;
  /** True when FCM reports the token is permanently invalid and should be pruned. */
  invalidToken: boolean;
  errorCode?: string;
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ACCESS_TOKEN_TTL_MS = 50 * 60_000;
const INVALID_CODES = new Set(['UNREGISTERED', 'INVALID_ARGUMENT']);

const tokenCache = new Map<string, { accessToken: string; expiresAt: number }>();

/** Clears cached FCM OAuth2 access tokens (used by tests). */
export function resetFcmTokenCache(): void {
  tokenCache.clear();
}

/** True when all required FCM HTTP v1 credentials are present. */
export function fcmConfigured(
  env: Pick<Env, 'FCM_PROJECT_ID' | 'FCM_CLIENT_EMAIL' | 'FCM_PRIVATE_KEY'>,
): boolean {
  return Boolean(env.FCM_PROJECT_ID && env.FCM_CLIENT_EMAIL && env.FCM_PRIVATE_KEY);
}

/** Builds a signed RS256 OAuth2 JWT assertion for the Firebase Messaging scope. */
export async function createFcmAssertion(
  env: Pick<Env, 'FCM_CLIENT_EMAIL' | 'FCM_PRIVATE_KEY'>,
  now = Date.now(),
): Promise<string> {
  if (!env.FCM_CLIENT_EMAIL || !env.FCM_PRIVATE_KEY) {
    throw new Error('FCM credentials are not configured');
  }
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToPkcs8Bytes(env.FCM_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const iat = Math.floor(now / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = toBase64Url(
    JSON.stringify({
      iss: env.FCM_CLIENT_EMAIL,
      scope: FCM_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat,
      exp: iat + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Exchanges an RS256 JWT assertion for a cached Google OAuth2 access token (50-min TTL). */
export async function getFcmAccessToken(
  env: Pick<Env, 'FCM_PROJECT_ID' | 'FCM_CLIENT_EMAIL' | 'FCM_PRIVATE_KEY'>,
  opts: { now?: number; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const now = opts.now ?? Date.now();
  const cacheKey = `${env.FCM_PROJECT_ID}:${env.FCM_CLIENT_EMAIL}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.accessToken;

  const fetchImpl = opts.fetchImpl ?? fetch;
  const assertion = await createFcmAssertion(env, now);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();

  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`FCM token exchange failed (${res.status})`);
  const data = (await res.json()) as { access_token?: unknown };
  if (typeof data?.access_token !== 'string' || !data.access_token) {
    throw new Error('FCM token exchange returned no access_token');
  }
  tokenCache.set(cacheKey, { accessToken: data.access_token, expiresAt: now + ACCESS_TOKEN_TTL_MS });
  return data.access_token;
}

interface FcmErrorBody {
  error?: {
    status?: unknown;
    details?: Array<{ errorCode?: unknown }>;
  };
}

function extractFcmErrorCode(err: FcmErrorBody | null): string | undefined {
  const details = err?.error?.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      if (typeof d?.errorCode === 'string' && d.errorCode) return d.errorCode;
    }
  }
  if (typeof err?.error?.status === 'string' && err.error.status) return err.error.status;
  return undefined;
}

/** Sends a notification to a single Android/FCM device token via FCM HTTP v1. Never logs tokens or keys. */
export async function sendFcmPush(
  env: Pick<Env, 'FCM_PROJECT_ID' | 'FCM_CLIENT_EMAIL' | 'FCM_PRIVATE_KEY'>,
  token: string,
  payload: FcmPayload,
  opts: { now?: number; fetchImpl?: typeof fetch } = {},
): Promise<FcmResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const accessToken = await getFcmAccessToken(env, opts);
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(env.FCM_PROJECT_ID!)}/messages:send`;

  const message: Record<string, unknown> = {
    token,
    notification: { title: payload.title, body: payload.body },
    data: { path: payload.path },
    android: {
      priority: 'HIGH',
      notification: {
        sound: 'default',
        ...(payload.collapseId ? { tag: payload.collapseId.slice(0, 64) } : {}),
      },
    },
  };

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ message }),
  });

  if (res.ok) return { ok: true, status: res.status, invalidToken: false };

  if (res.status === 401) {
    tokenCache.delete(`${env.FCM_PROJECT_ID}:${env.FCM_CLIENT_EMAIL}`);
  }

  let errorCode: string | undefined;
  try {
    errorCode = extractFcmErrorCode((await res.json()) as FcmErrorBody);
  } catch {
    // non-JSON error body
  }
  const invalidToken = res.status === 404 || (errorCode !== undefined && INVALID_CODES.has(errorCode));
  return { ok: false, status: res.status, invalidToken, errorCode };
}
