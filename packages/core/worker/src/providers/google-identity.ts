import { fromBase64Url } from '../lib/crypto.ts';
import type { IdentityProvider } from './types.ts';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const CLOCK_SKEW = 60;

export interface GoogleIdentityConfig {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
}

export interface Jwks {
  keys: (JsonWebKey & { kid?: string })[];
}

export class IdTokenError extends Error {}

const decodeJson = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part))) as Record<string, unknown>;

/**
 * Verifies a Google ID token: RS256 signature against the JWKS, then iss, aud, exp, nonce and email_verified. Returns the
 * verified address; whether it may sign in is the directory's to say (tenancy.ts). Pure (no network): pass the JWKS in.
 * `now` is epoch seconds.
 */
export async function verifyGoogleIdToken(idToken: string, opts: { jwks: Jwks; clientId: string; nonce: string; now?: number }): Promise<{ email: string }> {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new IdTokenError('malformed');
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeJson(parts[0]!);
    claims = decodeJson(parts[1]!);
  } catch {
    throw new IdTokenError('malformed');
  }
  if (header.alg !== 'RS256') throw new IdTokenError('alg');
  const jwk = opts.jwks.keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) throw new IdTokenError('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    fromBase64Url(parts[2]!),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) throw new IdTokenError('signature');
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (typeof claims.iss !== 'string' || !ISSUERS.includes(claims.iss)) throw new IdTokenError('iss');
  const aud = claims.aud;
  if (!(aud === opts.clientId || (Array.isArray(aud) && aud.includes(opts.clientId)))) throw new IdTokenError('aud');
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW <= now) throw new IdTokenError('exp');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW > now) throw new IdTokenError('iat');
  if (claims.nonce !== opts.nonce) throw new IdTokenError('nonce');
  if (claims.email_verified !== true) throw new IdTokenError('email_verified');
  if (typeof claims.email !== 'string' || !claims.email) throw new IdTokenError('email');
  return { email: claims.email.toLowerCase() };
}

/** Google sign-in for phones (authorization code + PKCE). Never used on the frame. */
export class GoogleIdentityProvider implements IdentityProvider {
  readonly id = 'google' as const;
  private jwks: { at: number; value: Jwks } | null = null;
  private doFetch: typeof fetch;
  constructor(private cfg: GoogleIdentityConfig) {
    this.doFetch = cfg.fetch ?? ((...a) => fetch(...a));
  }
  allowsDevSignIn() {
    return false;
  }
  authorizeUrl(p: { state: string; nonce: string; codeChallenge: string; redirectUri: string }) {
    const u = new URL(AUTH_URL);
    u.search = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: p.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state: p.state,
      nonce: p.nonce,
      code_challenge: p.codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return u.toString();
  }
  private async keys(): Promise<Jwks> {
    if (this.jwks && Date.now() - this.jwks.at < 3_600_000) return this.jwks.value;
    const res = await this.doFetch(JWKS_URL);
    if (!res.ok) throw new IdTokenError('jwks');
    const value = (await res.json()) as Jwks;
    this.jwks = { at: Date.now(), value };
    return value;
  }
  async exchangeCode(p: { code: string; codeVerifier: string; redirectUri: string; nonce: string }) {
    const res = await this.doFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: p.code,
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        redirect_uri: p.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: p.codeVerifier,
      }).toString(),
    });
    if (!res.ok) throw new IdTokenError('token exchange');
    const { id_token } = (await res.json()) as { id_token?: string };
    if (!id_token) throw new IdTokenError('no id_token');
    return verifyGoogleIdToken(id_token, { jwks: await this.keys(), clientId: this.cfg.clientId, nonce: p.nonce });
  }
}
