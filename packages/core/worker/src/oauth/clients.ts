// The apps that ask to connect. All are public clients (PKCE, no secret). A client id is either an https address of the
// app's Client ID Metadata Document, fetched when its user signs in, or an id this server gave out at registration.
import { z } from 'zod';
import type { LobbyRpc, OauthClient } from '../lobby/rpc.ts';
import { safeFetchText } from '../lib/safe-fetch.ts';

export const METADATA_MAX_BYTES = 10 * 1024;
export const METADATA_TIMEOUT_MS = 5000;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Where a code may be sent: https, or http on this machine (a desktop app). No fragment, no credentials. */
export function isRedirectUri(value: string): boolean {
  if (/[\u0000-\u0020\u007f\\]/.test(value) || value.includes('#')) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
}

/**
 * Whether a request may return to this address: one the client registered, exactly. A desktop app listens on whatever
 * port is free, so for http on this machine the port is not compared (RFC 8252 7.3).
 */
export function isRegisteredRedirect(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  if (!isRedirectUri(asked)) return false;
  const portless = (value: string) => {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) return null;
    url.port = '';
    return url.href;
  };
  const wanted = portless(asked);
  return wanted !== null && registered.some((uri) => portless(uri) === wanted);
}

export const clientMetadata = z.object({
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().max(2000).refine(isRedirectUri)).min(1).max(10),
});

/** The app's name as it is shown: one line, short. */
export const cleanName = (name: string | undefined): string =>
  (name ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 80) || 'Unnamed app';

const isMetadataUrl = (id: string): boolean => {
  if (!id.startsWith('https://') || id.includes('#')) return false;
  try {
    const url = new URL(id);
    // the address as the parser writes it (no dot segments), with a path
    return url.href === id && url.pathname !== '/';
  } catch {
    return false;
  }
};

/** The client an authorization request names, or null when there is none or its document is refused. */
export async function findClient(lobby: LobbyRpc, clientId: string, ownHost: string): Promise<OauthClient | null> {
  if (clientId.length > 500) return null;
  if (!isMetadataUrl(clientId)) return lobby.oauthClient(clientId, Date.now());
  try {
    const res = await safeFetchText(clientId, {
      accept: 'application/json',
      ownHost,
      maxBytes: METADATA_MAX_BYTES,
      timeoutMs: METADATA_TIMEOUT_MS,
      maxRedirects: 0,
    });
    if (res.status !== 200) return null;
    const json = JSON.parse(res.body) as { client_id?: unknown };
    const parsed = clientMetadata.safeParse(json);
    if (json.client_id !== clientId || !parsed.success) return null;
    return { client_id: clientId, name: cleanName(parsed.data.client_name), redirect_uris: parsed.data.redirect_uris };
  } catch {
    return null;
  }
}
