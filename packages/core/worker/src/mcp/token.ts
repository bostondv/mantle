import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { McpScope } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { mcpTokens, members } from '../db/schema.ts';
import { parseCredential } from '../household/id.ts';
import { hex } from '../lib/crypto.ts';

/** The server's one endpoint, outside /api: Bearer token only (front/app.ts routes it, mcp/route.ts checks it). */
export const MCP_PATH = '/mcp';
export const MCP_TOKEN_PREFIX = 'fdm_';

export const hashMcpSecret = async (secret: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));

export interface McpCaller {
  id: string;
  member_id: string;
  name: string;
  scope: McpScope;
}

/**
 * The caller behind a Bearer value `<household id>.<tag>.<secret>` (household/id.ts): the token must name this household,
 * exist here, and belong to an adult who can still sign in. Null otherwise.
 */
export async function findMcpCaller(db: Db, value: string, key: string, householdId: string): Promise<McpCaller | null> {
  if (value.length > 200) return null;
  const credential = await parseCredential(value, key);
  if (credential?.id !== householdId || !credential.token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const row = await db
    .select({ id: mcpTokens.id, member_id: mcpTokens.member_id, name: mcpTokens.name, scope: mcpTokens.scope })
    .from(mcpTokens)
    .innerJoin(members, eq(members.id, mcpTokens.member_id))
    .where(
      and(
        eq(mcpTokens.token_hash, await hashMcpSecret(credential.token)),
        isNull(members.archived_at),
        eq(members.kid, false),
        isNotNull(members.email),
      ),
    )
    .get();
  return row ?? null;
}
