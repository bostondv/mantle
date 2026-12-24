// What an assistant discovers about this server's OAuth sign-in (MCP authorization: RFC 9728, RFC 8414, RFC 9207). The
// Worker is both the resource (`<origin>/mcp`) and its authorization server (`<origin>`), on whatever origin it was asked.
import type { OAuthMetadata } from '@modelcontextprotocol/server';
import { MCP_PATH } from '../mcp/token.ts';

export const SCOPES = ['read', 'read_write'] as const;
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
export const SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';

export const resourceOf = (origin: string): string => `${origin}${MCP_PATH}`;

/** The WWW-Authenticate value of a 401 from /mcp: where to learn how to sign in. */
export function bearerChallenge(requestUrl: string, sentToken: boolean): string {
  const { origin } = new URL(requestUrl);
  const error = sentToken ? 'error="invalid_token", ' : '';
  return `Bearer ${error}resource_metadata="${origin}${RESOURCE_METADATA_PATH}${MCP_PATH}", scope="${SCOPES.join(' ')}"`;
}

export function serverMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    scopes_supported: [...SCOPES],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  } satisfies OAuthMetadata;
}
