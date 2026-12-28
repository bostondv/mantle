import { fromBase64Url } from '../lib/crypto.ts';
import type { GoogleEnv } from './store.ts';

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/**
 * Event reads and writes, the calendar list (read only, for the picker), Tasks writes, Drive for the backup folder
 * (drive.file: only files the app creates), and the email. The narrowest scopes for the calls we make.
 */
export const SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/drive.file',
].join(' ');

export const redirectUriFor = (origin: string) => `${origin}/api/google/callback`;

export const oauthConfigured = (env: Pick<GoogleEnv, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>): boolean =>
  !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET;

/** Google's consent screen. access_type=offline and prompt=consent make Google issue a refresh token. */
export function authorizeUrl(p: { clientId: string; redirectUri: string; state: string; codeChallenge: string }): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: 'code',
    scope: SCOPES,
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  }).toString();
  return u.toString();
}

/** A token endpoint refusal. `code` is Google's OAuth error code (e.g. invalid_grant), never the body. */
export class GoogleTokenError extends Error {
  constructor(public status: number, public code: string) {
    super(`google token endpoint ${status} ${code}`);
    this.name = 'GoogleTokenError';
  }
}

export interface TokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  /** space-separated granted scopes */
  scope?: string;
  id_token?: string;
}

async function postToken(form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  if (!res.ok) {
    let code = 'unknown';
    try {
      code = ((await res.json()) as { error?: string }).error ?? code;
    } catch {
      /* not JSON */
    }
    throw new GoogleTokenError(res.status, code);
  }
  return (await res.json()) as TokenResponse;
}

export const refreshAccessToken = (env: GoogleEnv, refreshToken: string) =>
  postToken({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
  });

export const exchangeCode = (env: GoogleEnv, p: { code: string; verifier: string; redirectUri: string }) =>
  postToken({
    grant_type: 'authorization_code',
    code: p.code,
    code_verifier: p.verifier,
    redirect_uri: p.redirectUri,
    client_id: env.GOOGLE_CLIENT_ID ?? '',
    client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
  });

/** Best effort: returns false instead of throwing. */
export async function revokeToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The email from the ID token. The token came straight from Google's token endpoint over TLS in this same request,
 * so the OpenID Connect rule that lets us skip signature checks applies; it is never taken from the browser.
 */
export function emailFromIdToken(idToken: string): string | null {
  const payload = idToken.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as { email?: unknown; email_verified?: unknown };
    return typeof claims.email === 'string' && claims.email_verified !== false ? claims.email.toLowerCase() : null;
  } catch {
    return null;
  }
}
