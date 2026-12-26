// Bearer session credential helpers and trusted Capacitor origin checks for native mobile clients.
// Never log raw tokens, credentials, or Authorization headers.

/** Native Capacitor WebView origins allowed to call /api/* with Bearer auth or during auth exchange. */
const TRUSTED_NATIVE_ORIGINS = new Set(['capacitor://localhost', 'https://localhost']);

/** Extracts `<token>` from an `Authorization: Bearer <token>` header, or undefined when absent or malformed. */
export function bearerOf(req: Request): string | undefined {
  return /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
}

/** True for trusted native Capacitor origins (`http://localhost` only in `ENV=local`). */
export function isTrustedNativeOrigin(origin: string | undefined, env: { ENV: string }): boolean {
  if (!origin) return false;
  if (TRUSTED_NATIVE_ORIGINS.has(origin)) return true;
  return env.ENV === 'local' && origin === 'http://localhost';
}

/** The request's Origin if it is a trusted native Capacitor origin, else null. */
export function corsOriginFor(req: Request, env: { ENV: string }): string | null {
  const origin = req.headers.get('origin') ?? undefined;
  return isTrustedNativeOrigin(origin, env) ? origin! : null;
}

/** Ensures `Origin` is listed in `Vary` without duplicating it. */
function appendVaryOrigin(headers: Headers): void {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('Vary', 'Origin');
    return;
  }
  const parts = existing.split(',').map((p) => p.trim().toLowerCase());
  if (!parts.includes('origin')) headers.set('Vary', `${existing}, Origin`);
}

/** Sets CORS response headers for a trusted native origin. */
export function applyCorsHeaders(headers: Headers, origin: string): void {
  headers.set('Access-Control-Allow-Origin', origin);
  appendVaryOrigin(headers);
}

/** Builds a 204 preflight response for a trusted native origin. */
export function corsPreflightResponse(origin: string): Response {
  const headers = new Headers();
  applyCorsHeaders(headers, origin);
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-None-Match');
  headers.set('Access-Control-Max-Age', '86400');
  return new Response(null, { status: 204, headers });
}

/**
 * True when a non-GET request carries an Authorization: Bearer header and comes from either a trusted
 * Capacitor origin or no Origin (native Share Extension / non-browser client). Browsers cannot forge
 * Authorization headers cross-site, so cookie-authenticated requests remain strictly same-origin.
 */
export function shouldAllowBearerOrigin(origin: string | undefined, hasBearer: boolean, env: { ENV: string }): boolean {
  if (!hasBearer) return false;
  return origin === undefined || isTrustedNativeOrigin(origin, env);
}
