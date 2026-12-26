import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { csrf } from 'hono/csrf';
import { secureHeaders } from 'hono/secure-headers';
import { bearerOf, shouldAllowBearerOrigin } from './auth/bearer.ts';
import type { AppEnv, Env } from './env.ts';

const strictCsp = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'"],
  imgSrc: ["'self'", 'blob:', 'data:'],
  fontSrc: ["'self'"],
  connectSrc: ["'self'"],
  mediaSrc: ["'self'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  baseUri: ["'none'"],
  formAction: ["'self'"],
};

// ENV=local only: the Vite dev server injects inline scripts/styles (HMR) and uses a websocket.
const localCsp = {
  ...strictCsp,
  scriptSrc: ["'self'", "'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  connectSrc: ["'self'", 'ws:', 'wss:'],
};

const common = {
  strictTransportSecurity: 'max-age=31536000; includeSubDomains',
  xContentTypeOptions: 'nosniff' as const,
  referrerPolicy: 'no-referrer' as const,
  xFrameOptions: 'DENY' as const,
  crossOriginResourcePolicy: 'same-origin' as const,
  permissionsPolicy: { camera: [] as string[], microphone: [] as string[], geolocation: [] as string[] },
};

const strict = secureHeaders({ ...common, contentSecurityPolicy: strictCsp });
const local = secureHeaders({ ...common, contentSecurityPolicy: localCsp });

/**
 * The server-rendered sign-in and pairing pages post a form, and the browser sends Origin: null under no-referrer,
 * which csrf would refuse. These pages send same-origin instead; everything else keeps no-referrer.
 */
const SAME_ORIGIN_REFERRER_PAGES = new Set(['/signin', '/signup', '/signin/code', '/signin/link', '/signin/device', '/pair', '/join', '/oauth/authorize']);

/** secureHeaders with a strict CSP (relaxed only when ENV=local). Camera is allowed on /photos* only. */
export const headers: MiddlewareHandler<{ Bindings: Pick<Env, 'ENV'>; Variables: { formAction?: string } }> = async (c, next) => {
  await (c.env.ENV === 'local' ? local : strict)(c, async () => {
    await next();
    if (new URL(c.req.url).pathname.startsWith('/photos')) c.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  });
  // secureHeaders sets its headers after next(), so the override goes last
  if (SAME_ORIGIN_REFERRER_PAGES.has(new URL(c.req.url).pathname)) c.res.headers.set('Referrer-Policy', 'same-origin');
  // the consent form's answer redirects to the connected app, and browsers hold that redirect to form-action
  const formAction = c.get('formAction');
  const csp = c.res.headers.get('Content-Security-Policy');
  if (formAction && csp) c.res.headers.set('Content-Security-Policy', csp.replace("form-action 'self'", `form-action 'self' ${formAction}`));
  // private site: never indexed, on every response (robots.txt also disallows everything)
  c.res.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
};

/** Multipart uploads are the only non-JSON bodies. */
const UPLOAD_PATH = /^\/api\/(photos\/albums\/[^/]+\/upload|import\/(?:photo|file)|recipes\/photo|drawings)$/;

/** hono's csrf(): Origin must equal this origin for form-type posts. Trusted native Bearer requests bypass it. Registered before apiGuard. */
export const csrfCheck: MiddlewareHandler<AppEnv> = (c, next) => {
  const url = new URL(c.req.url);
  const origin = c.req.header('origin');
  if (shouldAllowBearerOrigin(origin, bearerOf(c.req.raw) !== undefined, c.env)) return next();
  return csrf({ origin: (o) => o === url.origin })(c, next);
};

/**
 * Our stricter rule for /api: every non-GET request must carry an Origin equal to this origin (or a valid Bearer header from
 * a trusted Capacitor origin / no Origin for native share extensions) and a JSON content type (multipart only on the upload
 * paths), within the body limit (1 MB, 15 MB for uploads).
 */
export const apiGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method;
  c.header('cache-control', 'private, no-store');
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  const url = new URL(c.req.url);
  const origin = c.req.header('origin');
  const hasBearer = bearerOf(c.req.raw) !== undefined;
  if (origin !== url.origin && !shouldAllowBearerOrigin(origin, hasBearer, c.env)) return c.json({ error: 'bad_origin' }, 403);
  const ct = (c.req.header('content-type') ?? '').toLowerCase();
  const upload = UPLOAD_PATH.test(url.pathname);
  if (!(ct.startsWith('application/json') || (upload && ct.startsWith('multipart/form-data')))) return c.json({ error: 'json_required' }, 415);
  return bodyLimit({ maxSize: upload ? 15 * 1024 * 1024 : 1024 * 1024, onError: (cc) => cc.json({ error: 'too_large' }, 413) })(c, next);
};
