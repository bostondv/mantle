import type { HouseholdConfig } from '@fd/shared';
import { householdConnection, KEYS, markDisconnected, readAccess, readAccount, type Connection, type GoogleEnv } from './store.ts';
import { decryptToken } from './crypto.ts';
import { GoogleTokenError, refreshAccessToken, type TokenResponse } from './oauth.ts';

/** No Google account is connected, or Google has revoked the grant. Callers treat it as "skip". */
export class GoogleNotConnected extends Error {
  constructor() {
    super('google not connected');
    this.name = 'GoogleNotConnected';
  }
}

/** Refresh this long before Google's expiry so a request never starts with a token about to die. */
const SKEW_MS = 60_000;
/** KV rejects expiration TTLs under 60 s. */
const MIN_KV_TTL_S = 60;

/**
 * A usable access token for the connection's member: from the KV cache while it has more than a minute left, else
 * refreshed with the stored refresh token. invalid_grant (revoked or expired grant) disconnects that member.
 */
export async function getAccessToken(env: GoogleEnv, conn: Connection, now = Date.now()): Promise<string> {
  const cached = await readAccess(env.CACHE, conn.member);
  if (cached && cached.expires_at - SKEW_MS > now) return cached.token;

  const account = await readAccount(env.CACHE, conn);
  if (!account) throw new GoogleNotConnected();

  let refresh: string;
  try {
    refresh = await decryptToken(account.refresh, env.SESSION_KEY);
  } catch {
    // SESSION_KEY was rotated, or the value was damaged: the stored token can never be used again
    await markDisconnected(env.CACHE, conn.member, 'unreadable');
    throw new GoogleNotConnected();
  }

  let res: TokenResponse;
  try {
    res = await refreshAccessToken(env, refresh);
  } catch (err) {
    if (err instanceof GoogleTokenError && err.code === 'invalid_grant') {
      await markDisconnected(env.CACHE, conn.member, 'revoked');
      throw new GoogleNotConnected();
    }
    throw err;
  }

  await cacheAccessToken(env.CACHE, conn.member, res.access_token, res.expires_in ?? 3600, now);
  return res.access_token;
}

/** The access token of the household's Google duties: the primary's connection. */
export const householdToken = (env: GoogleEnv, household: HouseholdConfig, now = Date.now()) =>
  getAccessToken(env, householdConnection(household), now);

/** Caches an access token until about a minute before Google's expiry. Too-short lifetimes are not cached. */
export async function cacheAccessToken(kv: KVNamespace, member: string, token: string, lifetimeS: number, now = Date.now()): Promise<void> {
  const ttl = lifetimeS - SKEW_MS / 1000;
  if (ttl < MIN_KV_TTL_S) return;
  await kv.put(KEYS.access(member), JSON.stringify({ token, expires_at: now + lifetimeS * 1000 }), { expirationTtl: ttl });
}

/** Drops the cached access token, so the next call refreshes (used after a 401). */
export const forgetAccessToken = (env: GoogleEnv, member: string) => env.CACHE.delete(KEYS.access(member));
