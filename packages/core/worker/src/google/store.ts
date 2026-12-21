import type { BackupRecord, GoogleConnection, HouseholdConfig } from '@fd/shared';
import type { Env } from '../env.ts';

/** What the Google code reads from the Worker bindings. */
export type GoogleEnv = Pick<Env, 'CACHE' | 'SESSION_KEY' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'PUBLIC_ORIGIN'>;

/**
 * Whose Google connection a call uses. `member` is the adult whose connection supplies the token: the household's
 * Google duties use the primary's, a member calendar uses its owner's, and the Google routes use the caller's.
 * `primary` is the household's primary: the single connection from before per-member connections belongs to them.
 */
export interface Connection {
  member: string;
  primary: string;
}

/** The connection of one adult. */
export const connectionOf = (h: HouseholdConfig, member: string): Connection => ({ member, primary: h.primaryMember });

/** The primary's connection: the household's Google duties (family calendar, meals, household chores, backup). */
export const householdConnection = (h: HouseholdConfig): Connection => connectionOf(h, h.primaryMember);

/** One Google account, one adult's connection. Kept in KV under `google:member:<id>`. */
export interface GoogleAccount {
  email: string;
  scopes: string[];
  /** AES-GCM sealed refresh token (google/crypto.ts). Never the raw token. */
  refresh: string;
  connected_at: number;
}

export interface CachedAccessToken {
  token: string;
  /** epoch ms */
  expires_at: number;
}

/** Per connection: account, access token, notice and the pickers' listings. The backup record is per household. */
export const KEYS = {
  account: (member: string) => `google:member:${member}`,
  access: (member: string) => `google:access:${member}`,
  notice: (member: string) => `google:notice:${member}`,
  calendars: (member: string) => `google:calendars:${member}`,
  tasklists: (member: string) => `google:tasklists:${member}`,
  backup: 'google:backup',
} as const;

/** The single connection before per-member connections. Moved to the primary's key on first read, then never written again. */
export const LEGACY_ACCOUNT_KEY = 'google:account';

/** The calendar and Tasks pickers are cached per connection for this long. */
export const LISTING_TTL_S = 600;

export const readAccount = async (kv: KVNamespace, conn: Connection): Promise<GoogleAccount | null> => {
  const account = await kv.get<GoogleAccount>(KEYS.account(conn.member), 'json');
  if (account || conn.member !== conn.primary) return account;
  return adoptLegacyAccount(kv, conn.primary);
};

/**
 * One-time and idempotent: the legacy single connection becomes the primary's (KEYS.account(primary)) and the legacy key
 * goes. Runs on the first read of the primary's connection, and before a transfer of the primary role (so the connection
 * moves to the member it belongs to). Returns the account moved, or null when there was none.
 */
export async function adoptLegacyAccount(kv: KVNamespace, primary: string): Promise<GoogleAccount | null> {
  const legacy = await kv.get<GoogleAccount>(LEGACY_ACCOUNT_KEY, 'json');
  if (!legacy) return null;
  if (!(await kv.get(KEYS.account(primary)))) await kv.put(KEYS.account(primary), JSON.stringify(legacy));
  await kv.delete(LEGACY_ACCOUNT_KEY);
  return legacy;
}

export async function saveAccount(kv: KVNamespace, member: string, account: GoogleAccount): Promise<void> {
  await kv.put(KEYS.account(member), JSON.stringify(account));
  await kv.delete(KEYS.notice(member));
  await forgetListings(kv, member);
}

/** Forgets the connection, its cached access token and its listings. */
export async function clearAccount(kv: KVNamespace, member: string): Promise<void> {
  await kv.delete(KEYS.account(member));
  await kv.delete(KEYS.access(member));
  await kv.delete(KEYS.notice(member));
  await forgetListings(kv, member);
}

/** Google no longer accepts the grant: drop the connection and ask the member to connect again. */
export async function markDisconnected(kv: KVNamespace, member: string, reason: string): Promise<void> {
  await clearAccount(kv, member);
  await kv.put(KEYS.notice(member), reason);
}

/** The pickers' cached listings for one connection. */
export async function forgetListings(kv: KVNamespace, member: string): Promise<void> {
  await kv.delete(KEYS.calendars(member));
  await kv.delete(KEYS.tasklists(member));
}

export const readAccess = (kv: KVNamespace, member: string) => kv.get<CachedAccessToken>(KEYS.access(member), 'json');

/** The connection part of the status: connected, the account, and whether Google must be asked again. */
export async function connectionStatus(env: GoogleEnv, conn: Connection): Promise<GoogleConnection> {
  const account = await readAccount(env.CACHE, conn);
  const notice = await env.CACHE.get(KEYS.notice(conn.member));
  return {
    connected: account !== null,
    email: account?.email ?? null,
    scopes: account?.scopes ?? [],
    connected_at: account?.connected_at ?? null,
    needs_reconnect: account === null && notice !== null,
  };
}

/** Whether any adult has a Google connection: the household's Google calendars and the 5-minute sync run only then. */
export async function adultsConnected(household: HouseholdConfig, kv: KVNamespace): Promise<boolean> {
  for (const m of household.members) {
    if (m.kid || !m.email) continue;
    if (await readAccount(kv, connectionOf(household, m.id))) return true;
  }
  return false;
}
