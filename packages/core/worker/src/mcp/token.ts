import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { McpScope } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { mcpTokens, members, oauthGrants } from '../db/schema.ts';
import { parseCredential } from '../household/id.ts';
import { hex } from '../lib/crypto.ts';

/** The server's one endpoint, outside /api: Bearer token only (front/app.ts routes it, mcp/route.ts checks it). */
export const MCP_PATH = '/mcp';
export const MCP_TOKEN_PREFIX = 'fdm_';
/** An OAuth access token (oauth/grants.ts). */
export const OAUTH_ACCESS_PREFIX = 'fdo_';

export const hashMcpSecret = async (secret: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));

export interface McpCaller {
  id: string;
  member_id: string;
  name: string;
  scope: McpScope;
  kind: 'personal' | 'oauth';
}

/** Who may hold a credential: an adult who can still sign in. */
const canSignIn = and(isNull(members.archived_at), eq(members.kid, false), isNotNull(members.email));

/**
 * The caller behind a Bearer value `<household id>.<tag>.<secret>` (household/id.ts), a personal token or an OAuth access
 * token: it must name this household, exist here (and not have expired), and belong to an adult who can still sign in.
 * Null otherwise.
 */
export async function findMcpCaller(db: Db, value: string, key: string, householdId: string): Promise<McpCaller | null> {
  if (value.length > 200) return null;
  const credential = await parseCredential(value, key);
  if (credential?.id !== householdId) return null;
  const { token } = credential;
  if (token.startsWith(OAUTH_ACCESS_PREFIX)) {
    const grant = await db
      .select({ id: oauthGrants.id, member_id: oauthGrants.member_id, name: oauthGrants.client_name, scope: oauthGrants.scope })
      .from(oauthGrants)
      .innerJoin(members, eq(members.id, oauthGrants.member_id))
      .where(and(eq(oauthGrants.access_hash, await hashMcpSecret(token)), gt(oauthGrants.access_expires_at, Date.now()), canSignIn))
      .get();
    return grant ? { ...grant, kind: 'oauth' } : null;
  }
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const row = await db
    .select({ id: mcpTokens.id, member_id: mcpTokens.member_id, name: mcpTokens.name, scope: mcpTokens.scope })
    .from(mcpTokens)
    .innerJoin(members, eq(members.id, mcpTokens.member_id))
    .where(and(eq(mcpTokens.token_hash, await hashMcpSecret(token)), canSignIn))
    .get();
  return row ? { ...row, kind: 'personal' } : null;
}
