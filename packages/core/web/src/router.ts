// Tiny history router: a route table with lazy import() per screen. No nesting, no library.
import { lastCalendarView } from './screens/calendar/lastView.ts';
import { extraRoutes, extraSettingsCards } from './extensions.ts';
import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';

type Loader = () => Promise<{ default: ComponentType<any> }>;

export interface Route {
  pattern: string;
  load: Loader;
  /** which nav item is highlighted ('meals' for Recipes on phones, see plan) */
  nav?: string;
  /**
   * The route is an overlay (a full sheet): `under` gives the path rendered behind it, and `load` is the sheet. The
   * page behind stays mounted, so closing the sheet shows it as it was.
   */
  under?: (params: Record<string, string>) => string;
}

/** Settings is one screen on every one of its paths (the index beside the page on wide screens), so it stays mounted between them. */
const settings: Loader = () => import('./screens/settings/Settings.tsx');

/** Order matters: /recipes/new and /recipes/add are listed before /recipes/:id. */
export const routes: Route[] = [
  { pattern: '/', nav: 'today', load: () => import('./screens/today/Today.tsx') },
  { pattern: '/calendar/week', nav: 'calendar', load: () => import('./screens/calendar/Week.tsx') },
  { pattern: '/calendar/day', nav: 'calendar', load: () => import('./screens/calendar/Day.tsx') },
  { pattern: '/calendar/schedule', nav: 'calendar', load: () => import('./screens/calendar/Schedule.tsx') },
  { pattern: '/calendar/month', nav: 'calendar', load: () => import('./screens/calendar/Month.tsx') },
  { pattern: '/chores', nav: 'chores', load: () => import('./screens/chores/Chores.tsx') },
  { pattern: '/rewards', nav: 'chores', load: () => import('./screens/chores/Rewards.tsx') },
  { pattern: '/lists', nav: 'lists', load: () => import('./screens/lists/Lists.tsx') },
  { pattern: '/lists/:id', nav: 'lists', load: () => import('./screens/lists/Lists.tsx') },
  { pattern: '/meals', nav: 'meals', load: () => import('./screens/meals/Meals.tsx') },
  { pattern: '/recipes', nav: 'recipes', load: () => import('./screens/recipes/Recipes.tsx') },
  { pattern: '/recipes/new', nav: 'recipes', under: () => '/recipes', load: () => import('./screens/recipes/Edit.tsx') },
  { pattern: '/recipes/add', nav: 'recipes', load: () => import('./screens/recipes/AddRecipe.tsx') },
  { pattern: '/recipes/import', nav: 'recipes', load: () => import('./screens/recipes/AddRecipe.tsx') },
  { pattern: '/recipes/:id', nav: 'recipes', load: () => import('./screens/recipes/Recipe.tsx') },
  { pattern: '/recipes/:id/cook', nav: 'recipes', load: () => import('./screens/recipes/Cook.tsx') },
  { pattern: '/recipes/:id/edit', nav: 'recipes', under: (p) => `/recipes/${encodeURIComponent(p.id ?? '')}`, load: () => import('./screens/recipes/Edit.tsx') },
  { pattern: '/drafts/:id', nav: 'recipes', under: () => '/recipes', load: () => import('./screens/recipes/Review.tsx') },
  { pattern: '/photos', nav: 'photos', load: () => import('./screens/photos/Photos.tsx') },
  { pattern: '/photos/:album', nav: 'photos', load: () => import('./screens/photos/Album.tsx') },
  { pattern: '/screensaver', load: () => import('./screens/photos/Screensaver.tsx') },
  { pattern: '/notes', nav: 'notes', load: () => import('./screens/notes/Notes.tsx') },
  { pattern: '/notes/:id', nav: 'notes', load: () => import('./screens/notes/Note.tsx') },
  { pattern: '/draw', nav: 'draw', load: () => import('./screens/draw/Draw.tsx') },
  { pattern: '/draw/gallery', nav: 'draw', load: () => import('./screens/draw/Gallery.tsx') },
  { pattern: '/weather', nav: 'weather', load: () => import('./screens/weather/Weather.tsx') },
  { pattern: '/settings', nav: 'settings', load: settings },
  { pattern: '/settings/profile', nav: 'settings', load: settings },
  { pattern: '/settings/sync', nav: 'settings', load: settings },
  { pattern: '/settings/sync/google', nav: 'settings', load: settings },
  { pattern: '/settings/sync/lists', nav: 'settings', load: settings },
  { pattern: '/settings/apps', nav: 'settings', load: settings },
  { pattern: '/settings/apps/assistant', nav: 'settings', load: settings },
  { pattern: '/settings/apps/iphone', nav: 'settings', load: settings },
  { pattern: '/settings/notifications', nav: 'settings', load: settings },
  { pattern: '/settings/people', nav: 'settings', load: settings },
  { pattern: '/settings/family', nav: 'settings', load: settings },
  { pattern: '/settings/navigation', nav: 'settings', load: settings },
  { pattern: '/settings/meals', nav: 'settings', load: settings },
  { pattern: '/settings/meals/pantry', nav: 'settings', load: settings },
  { pattern: '/settings/devices', nav: 'settings', load: settings },
  { pattern: '/settings/data', nav: 'settings', load: settings },
  { pattern: '/settings/frame', nav: 'settings', load: settings },
  { pattern: '/menu', load: () => import('./screens/shell/Menu.tsx') },
  { pattern: '/pair/approve', load: () => import('./screens/settings/PairApprove.tsx') },
];

/** The page of each Settings card the product added: /settings/<id>, inside the Settings screen. A product route for the same path comes first. */
const cardRoutes = (): Route[] => extraSettingsCards().map((c) => ({ pattern: `/settings/${c.id}`, nav: 'settings', load: settings }));

const redirects: Record<string, () => string> = { '/calendar': () => `/calendar/${lastCalendarView()}` };

export interface Match {
  route: Route | null;
  params: Record<string, string>;
  path: string;
  query: URLSearchParams;
}

export function match(pathname: string, search = ''): Match {
  const path = redirects[pathname]?.() ?? (pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname);
  const parts = path.split('/');
  // the core routes first, then the ones the product added (startApp, extensions.ts)
  for (const route of [...routes, ...extraRoutes(), ...cardRoutes()]) {
    const pp = route.pattern.split('/');
    if (pp.length !== parts.length) continue;
    const params: Record<string, string> = {};
    if (pp.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = decodeURIComponent(parts[i]!)), true) : seg === parts[i]))) {
      return { route, params, path, query: new URLSearchParams(search) };
    }
  }
  return { route: null, params: {}, path, query: new URLSearchParams(search) };
}

export const current = signal<Match>(match(location.pathname, location.search));

/** Matches the address again: startApp calls it after registering the product's routes (the first match ran at import, before them). */
export function reroute(): void {
  current.value = match(location.pathname, location.search);
}

/** In-app pushes still on the history stack, so a sheet route knows whether back stays inside the app. */
let depth = 0;

/**
 * Closes a sheet route: back when we got here from inside the app (so the page behind keeps its place), otherwise
 * (deep link, reload) replaces the URL with `fallback`.
 */
export function closeOverlay(fallback: string) {
  if (guard) {
    ask(() => closeOverlay(fallback));
    return;
  }
  if (depth > 0) history.back();
  else navigate(fallback, { replace: true });
}

/**
 * Navigation guard (unsaved edits). While set, link clicks, `navigate`, `closeOverlay` and browser back/forward call it
 * instead of leaving; it shows its confirm and calls `proceed` on "Leave" (the guard is cleared first, so proceed
 * navigates for real) or `cancel` on "Keep editing". Pass null to remove it.
 */
type Guard = (proceed: () => void, cancel: () => void) => void;
let guard: Guard | null = null;
/** the URL the current route was entered at, restored when back is cancelled */
let here = location.pathname + location.search;

/** Runs the guard; "Leave" clears it, then performs `go`. */
function ask(go: () => void) {
  guard?.(
    () => {
      guard = null;
      go();
    },
    () => {},
  );
}

export function setNavigationGuard(fn: Guard | null) {
  guard = fn;
}

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (guard && !opts.replace) {
    ask(() => navigate(to, opts));
    return;
  }
  const url = new URL(to, location.origin);
  if (url.origin !== location.origin) {
    location.href = to;
    return;
  }
  if (opts.replace) history.replaceState(null, '', url);
  else {
    history.pushState(null, '', url);
    depth++;
  }
  here = url.pathname + url.search;
  current.value = match(url.pathname, url.search);
  window.scrollTo(0, 0);
}

window.addEventListener('popstate', () => {
  if (guard) {
    // cancel: put the current URL back (the stack keeps its shape), then ask
    history.pushState(null, '', here);
    ask(() => history.back());
    return;
  }
  if (depth > 0) depth--;
  here = location.pathname + location.search;
  current.value = match(location.pathname, location.search);
});

/** Intercepts same-origin <a> clicks so links navigate without a reload. Call once at boot. */
export function interceptLinks() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
    if (a.getAttribute('rel')?.includes('external')) return;
    e.preventDefault();
    navigate(a.pathname + a.search);
  });
}
