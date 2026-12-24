/** What an assistant's token may do: look, or look and add and change (never delete). */
export type McpScope = 'read' | 'read_write';

/** A personal access token for POST /mcp. The token itself is never returned after it is made. */
export interface McpToken {
  id: string;
  name: string;
  scope: McpScope;
  created_at: number;
  last_used_at: number | null;
}

/** An app connected with OAuth (Claude, ChatGPT): its name as it gave it, and where its sign-in returned to. */
export interface ConnectedApp {
  id: string;
  name: string;
  redirect_host: string;
  scope: McpScope;
  created_at: number;
  last_used_at: number | null;
}

/** GET /api/me/mcp-tokens: the signed-in adult's own tokens and connected apps. `url` is the server assistants connect to. */
export interface McpTokensResponse {
  tokens: McpToken[];
  apps: ConnectedApp[];
  url: string;
}

/** POST /api/me/mcp-tokens */
export interface CreateMcpTokenRequest {
  name: string;
  scope: McpScope;
}

/** The only response that carries the token. */
export interface McpTokenCreated extends McpToken {
  token: string;
  url: string;
}
