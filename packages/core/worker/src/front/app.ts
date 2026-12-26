// The front: the Worker's door. It settles what comes before any household is known (the security headers, the local-host
// guard, the pages and sign-in routes that need no household: front/auth.tsx, the operator routes), finds the household a
// request belongs to from its credentials, and hands the request to that household's Durable Object. A request that names no
// household goes to the fixed one when there is one, whose gate answers it; with none (hosted, before sign-up) the front
// answers the gate itself and never touches a household object.
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { applyCorsHeaders, bearerOf, corsOriginFor, corsPreflightResponse } from '../auth/bearer.ts';
import { sessionCookieName } from '../auth/cookie.ts';
import { clearSessionCookie } from '../auth/session.ts';
import { unauthenticatedRedirect } from '../auth/gate.ts';
import type { HostEnv } from '../env.ts';
import { HOUSEHOLD_HEADER } from '../household/id.ts';
import { discardBody } from '../lib/discard-body.ts';
import { headers } from '../middleware.ts';
import { MCP_PATH } from '../mcp/token.ts';
import { bearerChallenge } from '../oauth/metadata.ts';
import { DESTROY_HEADER } from '../routes/household.ts';
import { INBOX_PATH } from '../routes/import-inbox.ts';
import { operatorRoutes } from '../routes/operator.ts';
import { authFrontRoutes } from './auth.tsx';
import { DeletedHouseholds } from './deleted.ts';
import { localRoutes } from './local.ts';
import { mobileAuthRoutes } from './mobile-auth.ts';
import { oauthRoutes } from './oauth.tsx';
import { frontContextFor, householdOf, type FrontEnv, type FrontOptions } from './context.ts';

export type { FrontEnv, FrontOptions } from './context.ts';

// local mode serves mock data and a fixed clock: it answers only for a localhost Host, never for a public name
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|([a-z0-9-]+\.)*localhost)$/i;
const SESSION_COOKIES = ['__Host-session', 'session'];

/** The static files a signed-out browser may fetch (the sign-in pages' icons and fonts, the manifest); everything else needs a session. */
const PUBLIC_FILE = /^\/(favicon\.svg|favicon\.ico|favicon-32\.png|apple-touch-icon\.png|icon-192\.png|icon-512\.png|icon-maskable-512\.png|manifest\.webmanifest|robots\.txt)$|^\/fonts\//;

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

/** The request as the household sees it: the client's x-fd-* headers removed, the household id set, session cookies dropped when asked. */
function forHousehold(req: Request, id: string, dropSessionCookies: boolean): Request {
  const out = new Headers(req.headers);
  for (const name of Array.from(out.keys())) if (name.startsWith('x-fd-')) out.delete(name);
  if (dropSessionCookies) {
    const kept = (out.get('cookie') ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part && !SESSION_COOKIES.some((name) => part.startsWith(`${name}=`)));
    if (kept.length) out.set('cookie', kept.join('; '));
    else out.delete('cookie');
  }
  out.set(HOUSEHOLD_HEADER, id);
  return new Request(req, { headers: out });
}

/** The household's answer that its primary deleted it (routes/household.ts): the front destroys the object, and no household answers that. */
const DELETE_PATH = '/api/household/delete';
const isDeletion = (req: Request, res: Response): boolean =>
  new URL(req.url).pathname === DELETE_PATH && res.status === 200 && res.headers.get(DESTROY_HEADER) === 'household';

/**
 * Deletes a household: its open invitations are revoked first (no invitation can make anyone a member of it again), then its
 * object is destroyed (the object releases its sign-in addresses in the directory, and its photos and storage), and the caller's
 * session cookie is cleared. A failure part way leaves the household usable: the primary can ask again.
 */
async function deleteHousehold(c: Context<FrontEnv>, id: string, deleted: DeletedHouseholds): Promise<Response> {
  const f = c.var.front;
  try {
    const now = Date.now();
    for (const invite of await f.lobby.inviteList(id, now)) await f.lobby.inviteRevoke(id, invite.id, now);
    await f.household(id).destroy();
  } catch (err) {
    console.error('[front] household delete failed', errorName(err));
    return c.json({ error: 'delete_failed' }, 503);
  }
  deleted.mark(id);
  clearSessionCookie(c);
  return c.json({ ok: true });
}

/** A deleted household: 410, and the session cookie that named it is dropped. Its object is not reached. */
function goneHousehold(c: Context<FrontEnv>): Response {
  clearSessionCookie(c);
  return c.json({ error: 'household_deleted', message: 'This household was deleted.' }, 410);
}

const UNIVERSAL_LINK_PATHS = ['/auth/mobile-callback', '/recipes/add', '/join', '/pair/approve'];

export function createFront(options: FrontOptions = {}): Hono<FrontEnv> {
  if ((options.fixedHousehold ?? null) === null && !options.directory) {
    throw new Error('createFront: a directory is required when no household is fixed');
  }
  const front = new Hono<FrontEnv>();
  const deleted = new DeletedHouseholds();
  front.use('*', headers);
  // a request the front answers without reading its body (the local-host guard, the gate, a refusal, a deleted household) has
  // its body cancelled before the answer goes out (lib/discard-body.ts)
  front.use('*', async (c, next) => {
    await next();
    await discardBody(c.req.raw);
  });
  front.use('*', async (c, next) => {
    if (c.env.ENV === 'local' && !LOCAL_HOST.test(new URL(c.req.url).hostname)) {
      return c.json({ error: 'local mode only on localhost' }, 500);
    }
    c.set('front', frontContextFor(c.env, options));
    await next();
  });
  // CORS for trusted native Capacitor origins on /api/* (preflight + response headers).
  front.use('/api/*', async (c, next) => {
    const origin = corsOriginFor(c.req.raw, c.env);
    if (origin && c.req.method === 'OPTIONS') return corsPreflightResponse(origin);
    await next();
    if (origin) applyCorsHeaders(c.res.headers, origin);
  });
  // Universal Links (iOS) and Android App Links association documents.
  front.get('/.well-known/apple-app-site-association', (c) => {
    const appId = c.env.APPLE_APP_ID?.trim();
    if (!appId) return c.json({ error: 'not_found' }, 404);
    c.header('cache-control', 'public, max-age=3600');
    return c.json({ applinks: { apps: [], details: [{ appID: appId, paths: UNIVERSAL_LINK_PATHS }] } });
  });
  front.get('/.well-known/assetlinks.json', (c) => {
    const pkg = c.env.ANDROID_APP_PACKAGE?.trim();
    const fingerprints = (c.env.ANDROID_APP_SHA256 ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!pkg || fingerprints.length === 0) return c.json({ error: 'not_found' }, 404);
    c.header('cache-control', 'public, max-age=3600');
    return c.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fingerprints },
      },
    ]);
  });
  options.routes?.(front);
  front.route('/', operatorRoutes({ setup: options.operatorSetup === true }));
  // Mounted before authFrontRoutes so authFrontRoutes' strict same-origin /api/auth/* middleware does not block Capacitor origins on mobile exchange/dev-signin.
  front.route('/', mobileAuthRoutes());
  front.route('/', authFrontRoutes());
  front.route('/', oauthRoutes); // OAuth for hosted assistants: discovery, consent, tokens (front/oauth.tsx)
  front.route('/', localRoutes); // POST /api/test/seed, ENV=local only (front/local.ts)
  front.all('*', (c) => dispatch(c, deleted));
  front.onError((err, c) => {
    console.error('[front]', c.req.method, new URL(c.req.url).pathname, errorName(err));
    return c.json({ error: 'internal_error' }, 500);
  });
  return front;
}

async function dispatch(c: Context<FrontEnv>, deleted: DeletedHouseholds): Promise<Response> {
  const env = c.env;
  const fixed = c.var.front.fixed;
  const path = new URL(c.req.url).pathname;
  const mcp = path === MCP_PATH;
  const inbox = path === INBOX_PATH;
  const specialBearer = mcp || inbox;
  const bearer = bearerOf(c.req.raw);
  const cookie = getCookie(c, sessionCookieName(c.req.url, env));
  // /mcp and the import inbox take their Bearer token only. Every other request accepts a Bearer session credential
  // (taking precedence when present), falling back to the session cookie when no Authorization: Bearer header is sent.
  const credential = specialBearer ? bearer : (bearer ?? cookie);
  const routed = credential ? await householdOf(credential, env) : null;
  // /mcp never falls back to the fixed household: no valid credential, no household object
  if (mcp && routed === null) {
    c.header('www-authenticate', bearerChallenge(c.req.url, credential !== undefined));
    return c.json({ error: 'unauthorized' }, 401);
  }
  const id = routed ?? fixed;
  if (id === null) return gateOnly(c);
  if (await deleted.check(c.var.front.lobby, id, Date.now())) return goneHousehold(c);
  // Drop session cookies when a Bearer credential is present or when a cookie names no household, so the target DO sees only the active credential.
  const dropSessionCookies = !specialBearer && (bearer !== undefined || (cookie !== undefined && routed === null));
  const stub = env.HOUSEHOLD.get(env.HOUSEHOLD.idFromName(id));

  let res: Response;
  try {
    const forwarded = forHousehold(c.req.raw, id, dropSessionCookies);
    if (mcp) forwarded.headers.delete('cookie'); // /mcp ignores cookies
    res = await stub.fetch(forwarded);
  } catch (err) {
    console.error('[front] household object failed', errorName(err));
    return c.json({ error: 'household_unavailable' }, 503);
  }
  if (isDeletion(c.req.raw, res)) return deleteHousehold(c, id, deleted);
  if (res.headers.get('x-fd-serve') === 'asset') {
    // the household's gate let a file through: the built app serves it, with any cookie the household set
    const asset = await env.ASSETS.fetch(c.req.raw);
    const out = new Response(asset.body, asset);
    for (const cookie of res.headers.getSetCookie()) out.headers.append('set-cookie', cookie);
    return out;
  }
  return new Response(res.body, res); // a copy: the headers middleware sets headers on it
}

/**
 * No household is named and none is fixed: the gate's answer, without a household object. The public files come from the
 * built app; everything else is refused the way a household's gate refuses it.
 */
async function gateOnly(c: Context<FrontEnv>): Promise<Response> {
  const url = new URL(c.req.url);
  const path = url.pathname;
  const read = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (read && PUBLIC_FILE.test(path)) {
    // a copy, as dispatch makes of a household's asset: a fetched response's headers are immutable, and the headers middleware
    // sets its own on every answer (fonts and the manifest answered 500 with "Can't modify immutable headers")
    const asset = await c.env.ASSETS.fetch(c.req.raw);
    return new Response(asset.body, asset);
  }
  if (path.startsWith('/api/')) return c.json({ error: 'unauthorized' }, 401);
  const wantsHtml = (c.req.header('accept') ?? '').includes('text/html');
  if (wantsHtml && read) return c.redirect(unauthenticatedRedirect(c.req.raw, path + url.search), 302);
  return c.text('Unauthorized', 401);
}
