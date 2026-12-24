// Hand-written service worker. Two jobs:
//  1. Built app files (hashed /assets/*, fonts, icon sprite): cache first, so repeat visits start from disk.
//  2. The app shell (the HTML every screen shares): network first, and the last good copy when the network is gone, so the
//     installed app opens offline (the page then shows an offline banner; data is not cached, writes fail gracefully).
// Never cached: /api/*, photos, /signin and the other server-rendered auth pages, redirects and error answers. A cached shell
// only stands in when the network fails, so the Worker's sign-in gate always runs first; the page itself still calls
// /api/auth/me and goes to /signin on a 401.
// A shell is stored together with the files it names (assets are precached when it is stored), so an offline start never
// pairs HTML with chunks from another build. Bump VERSION to drop every old cache.
const VERSION = 'v4';
const CACHE = `mantle-${VERSION}`;
const SHELL = '/__shell';
const MAX_ASSETS = 300;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
    // No clients.claim(): taking over a page that is already running re-routes its in-flight and next fetches mid-request, and
    // some never settle (a write then neither retries nor rolls back). The first visit is not controlled until its next
    // navigation; the shell and the files it loaded are kept by the 'ensure-shell' message below, so offline starts still work.
  );
});

const cacheable = (url) => url.origin === location.origin && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/') || url.pathname === '/icons.svg');

// Pages the Worker renders itself (no app JS) and the API: never the app shell.
const notShell = (p) => p === '/signin' || p.startsWith('/signin/') || p === '/signup' || p === '/welcome' || p === '/pair' || p.startsWith('/oauth/') || p.startsWith('/.well-known/') || p.startsWith('/api/') || /\.[a-z0-9]+$/i.test(p);

const isHtml = (res) => (res.headers.get('content-type') || '').includes('text/html');

/** Stores a fresh shell and the files it names; drops asset copies from older builds beyond a small cap. */
async function keepShell(html, res) {
  const cache = await caches.open(CACHE);
  const named = [...html.matchAll(/(?:src|href)="(\/(?:assets|fonts)\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(
    named.map(async (u) => {
      if (await cache.match(u)) return;
      try {
        const r = await fetch(u);
        if (r.ok && !isHtml(r)) await cache.put(u, r);
      } catch {
        /* the next shell fetch tries again */
      }
    }),
  );
  await cache.put(SHELL, res);
  const keep = new Set(named);
  const stale = (await cache.keys()).filter((k) => {
    const p = new URL(k.url).pathname;
    return p.startsWith('/assets/') && !keep.has(p);
  });
  for (const k of stale.slice(0, Math.max(0, stale.length - MAX_ASSETS))) await cache.delete(k);
}

/** Stores the shell without a navigation (the first visit loads before this worker controls the page). Only when none is kept yet. */
async function ensureShell() {
  const cache = await caches.open(CACHE);
  if (await cache.match(SHELL)) return;
  try {
    const res = await fetch('/', { headers: { accept: 'text/html' } });
    if (!res.ok || res.redirected || !isHtml(res)) return;
    const html = await res.clone().text();
    if (html.includes('id="app"')) await keepShell(html, res);
  } catch {
    /* offline: the next visit tries again */
  }
}

/** Files the page already loaded before this worker took control (the first visit): keep them too, so an offline start has its first screen. */
async function keepLoaded(urls) {
  const cache = await caches.open(CACHE);
  for (const u of urls.slice(0, 80)) {
    try {
      const url = new URL(u, location.origin);
      if (!cacheable(url) || (await cache.match(url.href))) continue;
      const r = await fetch(url.href);
      if (r.ok && !isHtml(r)) await cache.put(url.href, r);
    } catch {
      /* the next visit tries again */
    }
  }
}

self.addEventListener('message', (e) => {
  const d = e.data;
  if (d && d.type === 'ensure-shell') e.waitUntil(Promise.all([ensureShell(), keepLoaded(Array.isArray(d.loaded) ? d.loaded.filter((x) => typeof x === 'string') : [])]));
});

async function shell(e) {
  const req = e.request;
  try {
    const res = await fetch(req);
    if (res.ok && res.type === 'basic' && !res.redirected && isHtml(res)) {
      const html = await res.clone().text();
      if (html.includes('id="app"')) e.waitUntil(keepShell(html, res.clone()).catch(() => {}));
    } else if (res.status >= 500) {
      const hit = await (await caches.open(CACHE)).match(SHELL);
      if (hit) return hit;
    }
    return res;
  } catch {
    const hit = await (await caches.open(CACHE)).match(SHELL);
    if (hit) return hit;
    // no shell kept: the browser's own offline page, as a rejected fetch would give (not an uncaught respondWith error)
    return Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate') {
    if (url.origin === location.origin && !notShell(url.pathname)) e.respondWith(shell(e));
    return;
  }
  if (!cacheable(url)) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      // Offline and not cached: answer 503 rather than reject. A rejected respondWith reaches the page as an uncaught
      // "Load failed" error for every chunk, stylesheet, font and the icon sprite the offline screen asked for.
      const res = await fetch(req).catch(() => new Response('', { status: 503, statusText: 'Offline' }));
      // a missing chunk the server answers with the app shell (200 text/html) must not be kept as if it were the file
      if (res.ok && !isHtml(res)) cache.put(req, res.clone()).catch(() => {});
      return res;
    }),
  );
});
