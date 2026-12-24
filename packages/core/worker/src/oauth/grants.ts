// The connected apps of a household: access tokens for an hour, refresh tokens that change at every use. Only hashes are
// stored. A refresh token presented twice means someone else holds a copy, so the whole grant goes.
import { and, asc, desc, eq, gt, lt } from 'drizzle-orm';
import type { ConnectedApp, McpScope } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { oauthGrants, oauthUsedRefresh } from '../db/schema.ts';
import { randomToken } from '../lib/crypto.ts';
import { hashMcpSecret, OAUTH_ACCESS_PREFIX } from '../mcp/token.ts';

export const OAUTH_REFRESH_PREFIX = 'fdr_';
export const ACCESS_TTL_MS = 3_600_000;
/** A connection not used for this long ends. */
export const REFRESH_TTL_MS = 90 * 24 * ACCESS_TTL_MS;
export const MAX_APPS_PER_MEMBER = 20;

export interface GrantInput {
  grant_id: string;
  member_id: string;
  client_id: string;
  client_name: string;
  redirect_host: string;
  scope: McpScope;
}

export interface RefreshInput {
  /** The refresh token's secret part (the household is already picked from the credential). */
  token: string;
  client_id: string;
  /** The scope the client asks for, if it does. */
  scope: string | null;
}

/** The secrets, once. The front scopes them to the household. */
export interface IssuedTokens {
  access: string;
  refresh: string;
  scope: McpScope;
}

async function newTokens() {
  const access = OAUTH_ACCESS_PREFIX + randomToken(32);
  const refresh = OAUTH_REFRESH_PREFIX + randomToken(32);
  const now = Date.now();
  return {
    access,
    refresh,
    columns: {
      access_hash: await hashMcpSecret(access),
      access_expires_at: now + ACCESS_TTL_MS,
      refresh_hash: await hashMcpSecret(refresh),
      expires_at: now + REFRESH_TTL_MS,
    },
  };
}

export async function issueGrant(db: Db, input: GrantInput, createdAt: number): Promise<IssuedTokens> {
  const { access, refresh, columns } = await newTokens();
  const { grant_id, ...who } = input;
  await db.delete(oauthGrants).where(lt(oauthGrants.expires_at, Date.now()));
  const mine = await db.select({ id: oauthGrants.id }).from(oauthGrants).where(eq(oauthGrants.member_id, input.member_id)).orderBy(asc(oauthGrants.expires_at)).all();
  for (const old of mine.slice(0, Math.max(0, mine.length - MAX_APPS_PER_MEMBER + 1))) await revokeGrant(db, old.id);
  await db.insert(oauthGrants).values({ id: grant_id, ...who, ...columns, created_at: createdAt, last_used_at: null });
  return { access, refresh, scope: input.scope };
}

export async function refreshGrant(db: Db, input: RefreshInput, at: number): Promise<IssuedTokens | null> {
  const hash = await hashMcpSecret(input.token);
  const next = await newTokens();
  const used = await db.select().from(oauthUsedRefresh).where(eq(oauthUsedRefresh.hash, hash)).get();
  if (used) {
    await revokeGrant(db, used.grant_id);
    return null;
  }
  const grant = await db.select().from(oauthGrants).where(and(eq(oauthGrants.refresh_hash, hash), gt(oauthGrants.expires_at, Date.now()))).get();
  if (!grant || grant.client_id !== input.client_id) return null;
  if (grant.scope === 'read' && input.scope?.split(' ').includes('read_write')) return null;
  await db.insert(oauthUsedRefresh).values({ hash, grant_id: grant.id, used_at: Date.now() });
  await db.delete(oauthUsedRefresh).where(lt(oauthUsedRefresh.used_at, Date.now() - REFRESH_TTL_MS));
  await db.update(oauthGrants).set({ ...next.columns, last_used_at: at }).where(eq(oauthGrants.id, grant.id));
  return { access: next.access, refresh: next.refresh, scope: grant.scope };
}

/** Ends a grant (only the member's own when one is named). False when there was none. */
export async function revokeGrant(db: Db, grantId: string, memberId?: string): Promise<boolean> {
  const mine = memberId === undefined ? undefined : eq(oauthGrants.member_id, memberId);
  const gone = await db.delete(oauthGrants).where(and(eq(oauthGrants.id, grantId), mine)).returning({ id: oauthGrants.id });
  return gone.length > 0;
}

export async function connectedApps(db: Db, memberId: string): Promise<ConnectedApp[]> {
  return db
    .select({
      id: oauthGrants.id,
      name: oauthGrants.client_name,
      redirect_host: oauthGrants.redirect_host,
      scope: oauthGrants.scope,
      created_at: oauthGrants.created_at,
      last_used_at: oauthGrants.last_used_at,
    })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.member_id, memberId), gt(oauthGrants.expires_at, Date.now())))
    .orderBy(desc(oauthGrants.created_at))
    .all();
}
