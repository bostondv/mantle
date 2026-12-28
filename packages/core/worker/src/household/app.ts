// The household's HTTP app, served inside its Durable Object: the routes of one household against its own database, KV and
// bucket (scoped by the object). The front has already picked the household. Here: the not-set-up rule, the gate, the CSRF and
// body rules, the routes, and the answer for a static file (the front serves ASSETS for it; the object never touches ASSETS).
// The sign-in pages, the code and link flows and the pairing start (before a household is known) are the front's (front/).
import { Hono } from 'hono';
import type { Entitlements, HouseholdConfig } from '@fd/shared';
import { gate } from '../auth/gate.ts';
import type { DemoInfo } from '../demo/create.ts';
import { refuseInDemo } from '../demo/refuse.ts';
import type { Db } from '../db/index.ts';
import type { AppEnv } from '../env.ts';
import type { LobbyRpc } from '../lobby/rpc.ts';
import type { NoticeCategory } from '../push/notice.ts';
import type { Directory } from '../tenancy.ts';
import { loadHousehold } from '../household.ts';
import { mountAfterWrites, onRouteError } from './http.ts';
import { mcpRoutes } from '../mcp/route.ts';
import { MCP_PATH } from '../mcp/token.ts';
import { mcpTokenRoutes } from '../routes/mcp-tokens.ts';
import { loadEntitlements } from '../entitlements/plan.ts';
import { meteredProviders } from '../entitlements/ai.ts';
import { reserveRoom } from '../entitlements/guard.ts';
import { refuseWithoutPlan } from '../entitlements/write-guard.ts';
import { apiGuard, csrfCheck } from '../middleware.ts';
import { getProviders } from '../providers/index.ts';
import { authRoutes } from '../routes/auth.ts';
import { inviteRoutes } from '../routes/invites.ts';
import { calendarRoutes } from '../routes/calendar.ts';
import { choresRoutes } from '../routes/chores.ts';
import { devicesRoutes } from '../routes/devices.ts';
import { draftsRoutes } from '../routes/drafts.ts';
import { drawingsRoutes } from '../routes/drawings.ts';
import { geocodeRoutes } from '../routes/geocode.ts';
import { googleRoutes } from '../routes/google.ts';
import { groceriesRoutes } from '../routes/groceries.ts';
import { clockRoutes, householdRoutes } from '../routes/household.ts';
import { importRoutes } from '../routes/import.ts';
import { importTokenRoutes, inboxRoutes, INBOX_PATH } from '../routes/import-inbox.ts';
import { listsRoutes } from '../routes/lists.ts';
import { meSyncRoutes } from '../routes/me-sync.ts';
import { mealsRoutes } from '../routes/meals.ts';
import { notesRoutes } from '../routes/notes.ts';
import { pantryRoutes } from '../routes/pantry.ts';
import { photosRoutes } from '../routes/photos.ts';
import { pushRoutes } from '../routes/push.ts';
import { qrRoutes } from '../routes/qr.ts';
import { recipesRoutes } from '../routes/recipes.ts';
import { rewardsRoutes, starsRoutes } from '../routes/rewards.ts';
import { shareRoutes } from '../routes/share.ts';
import { loadTestState, TEST_NOTICE, testRoutes } from '../routes/test.ts';
import { todayRoutes } from '../routes/today.ts';
import { weatherRoutes } from '../routes/weather.ts';

/** Stands in for a household that is not set up: no members, so nobody can sign in. */
const NOT_SET_UP: HouseholdConfig = {
  name: '',
  timezone: 'UTC',
  primaryMember: '',
  location: { name: '', lat: 0, lon: 0 },
  groceryList: '',
  choresList: null,
  members: [],
};
const NOT_SET_UP_MESSAGE = 'Household not set up — run npm run household:import';

/** Served before the household exists: the static files the sign-in pages need. Everything else is refused. */
const servedWithoutHousehold = (path: string, method: string): boolean =>
  (path === '/auth.css' && method === 'GET') ||
  path === '/auth.js' ||
  path === '/favicon.svg' ||
  path === '/favicon.ico' ||
  path === '/robots.txt' ||
  path.startsWith('/fonts/');

export interface HouseholdAppOptions {
  db: Db;
  householdId: string;
  /** Runs after a write to the household or its Google connections: the object reschedules its alarms (the time zone and the connections decide them). */
  afterChange: () => Promise<void>;
  /** Claims and releases the members' addresses (tenancy.ts). */
  directory: Directory;
  /** The demo marker (null: a real household). Read per request: createDemo sets it after the app is built. */
  demo?: () => DemoInfo | null;
  /** The host's notice category (push/notice.ts). */
  notice?: NoticeCategory;
  /** The lobby: invites and rate limits (lobby/rpc.ts). */
  lobby: LobbyRpc;
  /** The plan until one is pushed (the entry's default, entitlements/plan.ts). */
  defaults: Entitlements;
}

/** The app for one household object. Built per object: the database and the household id are its own. */
export function createHouseholdApp({ db, householdId, afterChange, demo = () => null, notice, directory, lobby, defaults }: HouseholdAppOptions): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    c.set('db', db);
    c.set('householdId', householdId);
    c.set('directory', directory);
    c.set('lobby', lobby);
    c.set('demo', demo());
    // ENV=local only: the clock override and data scenarios tests set through /api/test/state (routes/test.ts)
    const scenarios = c.env.ENV === 'local' ? await loadTestState(c.env.CACHE) : [];
    c.set('notice', notice ?? (scenarios.includes('host-notice') ? TEST_NOTICE : null));
    await next();
  });

  // the household from its own database, then the providers built from it
  app.use('*', async (c, next) => {
    const household = await loadHousehold(db);
    const path = new URL(c.req.url).pathname;
    if (!household && !servedWithoutHousehold(path, c.req.method)) {
      if (path.startsWith('/api/')) return c.json({ error: 'household_not_set_up', message: NOT_SET_UP_MESSAGE }, 503);
      return c.text(NOT_SET_UP_MESSAGE, 503);
    }
    const h = household ?? NOT_SET_UP;
    c.set('household', h);
    c.set('plan', await loadEntitlements(db, defaults));
    // an AI import is charged on its first model call (entitlements/ai.ts), against this household's month
    c.set('providers', meteredProviders(getProviders(c.env, db, h), () => reserveRoom(c, 'ai_imports_per_month')));
    await next();
  });

  // a demo household refuses what would reach outside it or let someone back in, and everything once expired (demo/refuse.ts)
  app.use('*', refuseInDemo);

  // assistants (MCP): a personal access token only, so it sits before the cookie gate and the plan's write guard (mcp/route.ts)
  app.route(MCP_PATH, mcpRoutes(afterChange));

  // the auth gate: no session, no access (except the public paths in auth/gate.ts)
  app.use('*', gate);

  // a household on no plan is read-only: its writes are refused 402 before their routes run (entitlements/write-guard.ts)
  app.use('*', refuseWithoutPlan);

  // the import inbox: Bearer token only (public to the gate, exempt from the Origin rule; see routes/import-inbox.ts)
  app.route(INBOX_PATH, inboxRoutes);

  // CSRF (Origin + JSON), body limit
  app.use('/api/*', csrfCheck, apiGuard);

  // after a write to the household or its Google connections, the object reschedules its alarms (see afterChange)
  mountAfterWrites(app, afterChange);

  app.route('/', shareRoutes);
  app.route('/api/auth', authRoutes);
  app.route('/api/household/invites', inviteRoutes);
  app.route('/api/household', householdRoutes);
  app.route('/api/clock', clockRoutes);
  app.route('/api/today', todayRoutes);
  app.route('/api/calendar', calendarRoutes);
  app.route('/api/chores', choresRoutes);
  app.route('/api/rewards', rewardsRoutes);
  app.route('/api/stars', starsRoutes);
  app.route('/api/lists', listsRoutes);
  app.route('/api/me/import-token', importTokenRoutes);
  app.route('/api/me/mcp-tokens', mcpTokenRoutes);
  app.route('/api/me', meSyncRoutes);
  app.route('/api/notes', notesRoutes);
  app.route('/api/drawings', drawingsRoutes);
  app.route('/api/meals', mealsRoutes);
  app.route('/api/recipes', recipesRoutes);
  app.route('/api/import', importRoutes);
  app.route('/api/drafts', draftsRoutes);
  app.route('/api/groceries', groceriesRoutes);
  app.route('/api/pantry', pantryRoutes);
  app.route('/api/photos', photosRoutes);
  app.route('/api/push', pushRoutes);
  app.route('/api/weather', weatherRoutes);
  app.route('/api/geocode', geocodeRoutes);
  app.route('/api/devices', devicesRoutes);
  app.route('/api/qr', qrRoutes);
  app.route('/api/google', googleRoutes);
  app.route('/api/test', testRoutes); // 404 unless ENV=local
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  // a static file or page the gate let through: the front serves ASSETS for it, and keeps this response's Set-Cookie
  app.all('*', (c) => {
    c.header('x-fd-serve', 'asset');
    return c.body(null, 200);
  });

  app.onError(onRouteError);

  return app;
}
