import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env.ts';
import { signinPath } from './next.ts';
import { loadSession } from './session.ts';

/**
 * Paths reachable without a session in a household's app. Everything else needs one, static assets included.
 *  - /api/auth/* are the sign-in and pairing endpoints (each checks what it needs itself)
 *  - /fonts/*, the favicon, the app icons, the manifest and /robots.txt (Disallow: /)
 *  - the sign-in pages (/signin, /signin/code, /signin/link, /signin/device, /pair, /join) and /auth.css and /auth.js are the
 *    front's: they never reach a household's app, so they are not listed here.
 * `/pair/approve` is deliberately NOT public: it is an app route for a signed-in phone.
 */
export function isPublicPath(path: string): boolean {
  return (
    path === '/favicon.svg' ||
    path === '/favicon.ico' ||
    path === '/favicon-32.png' ||
    path === '/apple-touch-icon.png' ||
    path === '/icon-192.png' ||
    path === '/icon-512.png' ||
    path === '/icon-maskable-512.png' ||
    path === '/manifest.webmanifest' ||
    path === '/robots.txt' ||
    path === '/api/recipes/import/inbox' || // Bearer import token, checked by the route (routes/import-inbox.ts)
    path.startsWith('/fonts/') ||
    path.startsWith('/api/auth/')
  );
}

/** A frame's browser (the Android kiosk app appends MantleFrame/<version> to its user agent: apps/frame). */
export const isFrameBrowser = (req: Request): boolean => (req.headers.get('user-agent') ?? '').includes('MantleFrame/');

/** Where an unauthenticated document request goes: the frame's pairing page, or the sign-in page (keeping the path as next). */
export function unauthenticatedRedirect(req: Request, path: string): string {
  return isFrameBrowser(req) ? '/pair' : signinPath(path);
}

export const gate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await loadSession(c);
  c.set('session', session);
  const url = new URL(c.req.url);
  const path = url.pathname;
  if (session) return next();
  if (isPublicPath(path)) return next();
  if (path.startsWith('/api/')) return c.json({ error: 'unauthorized' }, 401);
  const wantsHtml = (c.req.header('accept') ?? '').includes('text/html');
  if (wantsHtml && (c.req.method === 'GET' || c.req.method === 'HEAD')) return c.redirect(unauthenticatedRedirect(c.req.raw, path + url.search), 302);
  return c.text('Unauthorized', 401);
};
