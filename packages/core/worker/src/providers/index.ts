import type { Db } from '../db/index.ts';
import type { Env } from '../env.ts';
import { MockCalendarProvider } from './mock-calendar.ts';
import { identityFor } from './identity.ts';
import { GoogleCalendarProvider } from './google-calendar.ts';
import { CachedCalendarProvider } from '../calendar/cache.ts';
import { BuiltinCalendarProvider } from './builtin-calendar.ts';
import { HouseholdCalendarProvider, type FeedSide, type GoogleSide } from './household-calendar.ts';
import { feedEvent, feedRange } from '../calendar/feeds.ts';
import { oauthConfigured } from '../google/oauth.ts';
import { GoogleTasksProvider } from './google-tasks.ts';
import { adultsConnected, connectionOf, readAccount } from '../google/store.ts';
import type { HouseholdConfig } from '@fd/shared';
import {
  FixedClock, MockPageFetcher, MockRecipeExtractor, MockWeatherProvider, notImplemented, SystemClock,
} from './mock-misc.ts';
import { MockTasksProvider } from './mock-tasks.ts';
import { FetchPageFetcher } from './fetch-page.ts';
import { OpenMeteoWeatherProvider } from './open-meteo.ts';
import { WorkersAiExtractor } from './recipe-extractor.ts';
import { NotImplementedError } from './types.ts';
import type {
  CalendarProvider, Clock, IdentityProvider, PageFetcher, RecipeExtractor, TasksProvider, WeatherProvider,
} from './types.ts';

export * from './types.ts';
export { FIXED_NOW } from './mock-misc.ts';

export interface Providers {
  clock: Clock;
  calendar: CalendarProvider;
  tasks: TasksProvider;
  weather: WeatherProvider;
  identity: IdentityProvider;
  extractor: RecipeExtractor;
  fetcher: PageFetcher;
}

function pick<T>(name: string, value: string, options: Record<string, () => T>): T {
  const make = options[value];
  if (!make) throw new NotImplementedError(`${name}=${value}`);
  return make();
}

const PROVIDER_VARS = ['CALENDAR_PROVIDER', 'TASKS_PROVIDER', 'WEATHER_PROVIDER', 'IDENTITY_PROVIDER', 'RECIPE_EXTRACTOR', 'PAGE_FETCHER'] as const;

/**
 * Mock providers and the fixed clock exist for ENV=local only (wrangler env.local). Anywhere else this throws, so
 * every request fails with a 500 rather than serving canned data. Checked on every getProviders call.
 */
function refuseMocksOutsideLocal(env: Env): void {
  if (env.ENV === 'local') return;
  const found: string[] = PROVIDER_VARS.filter((k) => env[k] === 'mock');
  if (env.CLOCK === 'fixed') found.push('CLOCK=fixed');
  if (found.length) throw new Error(`mock or fixed configuration outside ENV=local: ${found.join(', ')}`);
}

/**
 * Chooses every provider from env vars (CALENDAR_PROVIDER=mock|google and so on).
 * Real adapters other than the mocks are typed stubs that throw "not implemented" until their area's milestone.
 * Adding a real adapter: implement the interface in providers/<name>.ts and add it to the table here.
 * The household (from its own database, see household.ts) supplies the clock's time zone, the family calendar and the
 * weather location. Who may sign in is the directory's, not a provider's (tenancy.ts).
 */
export function getProviders(env: Env, db: Db, household: HouseholdConfig): Providers {
  refuseMocksOutsideLocal(env);
  const clock = pick<Clock>('CLOCK', env.CLOCK, {
    fixed: () => new FixedClock(household.timezone),
    system: () => new SystemClock(household.timezone),
  });
  return {
    clock,
    calendar: householdCalendar(env, db, clock, household),
    tasks: tasksForMember(env, db, clock, household, household.primaryMember),
    weather: pick<WeatherProvider>('WEATHER_PROVIDER', env.WEATHER_PROVIDER, {
      mock: () => new MockWeatherProvider(),
      'open-meteo': () => new OpenMeteoWeatherProvider({ location: household.location, timezone: household.timezone, clock, cache: env.SHARED_CACHE }),
    }),
    identity: identityFor(env),
    extractor: pick<RecipeExtractor>('RECIPE_EXTRACTOR', env.RECIPE_EXTRACTOR, {
      mock: () => new MockRecipeExtractor(),
      'workers-ai': () => (env.AI ? new WorkersAiExtractor(env.AI) : notImplemented('WorkersAiExtractor without an AI binding')),
      claude: () => notImplemented('ClaudeExtractor'),
    }),
    fetcher: pick<PageFetcher>('PAGE_FETCHER', env.PAGE_FETCHER, { mock: () => new MockPageFetcher(), fetch: () => new FetchPageFetcher() }),
  };
}

/**
 * The household's calendar: the built-in calendar, Google, and the ICS subscriptions (calendar/feeds.ts). CALENDAR_PROVIDER=mock
 * puts the mock table in Google's place (ENV=local only), so every source runs locally too. builtin and google are the same
 * (google is the older name): Google joins when the Google client is configured and an adult connects.
 */
function householdCalendar(env: Env, db: Db, clock: Clock, household: HouseholdConfig): CalendarProvider {
  const google = pick<GoogleSide | null>('CALENDAR_PROVIDER', env.CALENDAR_PROVIDER, {
    mock: () => mockGoogle(db, clock, household),
    builtin: () => (googleCalendarLive(env) ? liveGoogle(env, db, clock, household) : null),
    google: () => liveGoogle(env, db, clock, household),
  });
  return new HouseholdCalendarProvider({
    household,
    clock,
    builtin: new BuiltinCalendarProvider(db, clock),
    google,
    feeds: feedsOf(db, household.timezone),
  });
}

/** The mock table as the Google side: every adult is connected (ENV=local). */
function mockGoogle(db: Db, clock: Clock, household: HouseholdConfig): GoogleSide {
  return {
    provider: new MockCalendarProvider(db, clock, household),
    connected: async () => true,
    anyConnected: async () => true,
  };
}

/**
 * Whether the household's calendar reads Google. CALENDAR_PROVIDER=google always does (as it always has); builtin does when the
 * Google client is configured on this server (so the built-in calendar works without Google). The mock is not Google.
 */
export function googleCalendarLive(env: Env): boolean {
  return env.CALENDAR_PROVIDER === 'google' || (env.CALENDAR_PROVIDER === 'builtin' && oauthConfigured(env));
}

/** The live Google side, read through its cache, with a failing family calendar as a warning. */
function liveGoogle(env: Env, db: Db, clock: Clock, household: HouseholdConfig): GoogleSide {
  return {
    provider: new CachedCalendarProvider(new GoogleCalendarProvider(env, clock, household, { familyWarns: true }), db, env, clock, household),
    connected: async (member) => (await readAccount(env.CACHE, connectionOf(household, member))) !== null,
    anyConnected: () => adultsConnected(household, env.CACHE),
  };
}

function feedsOf(db: Db, tz: string): FeedSide {
  return { range: (from, to) => feedRange(db, tz, from, to), get: (id) => feedEvent(db, tz, id) };
}

/**
 * The Tasks provider for one adult's Google: the primary's for the household's duties (getProviders), a member's own for
 * their lists and "My chores". In ENV=local the mock stands in for every adult's Google, each in its own namespace.
 */
export function tasksForMember(env: Env, db: Db, clock: Clock, household: HouseholdConfig, member: string): TasksProvider {
  refuseMocksOutsideLocal(env);
  return pick<TasksProvider>('TASKS_PROVIDER', env.TASKS_PROVIDER, {
    mock: () => new MockTasksProvider(db, clock, member),
    google: () => new GoogleTasksProvider(env, connectionOf(household, member)),
  });
}
