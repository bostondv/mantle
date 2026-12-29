import type { Entitlements, HouseholdConfig } from '@fd/shared';
import type { DemoInfo } from './demo/create.ts';
import type { Session } from './auth/session.ts';
import type { Db } from './db/index.ts';
import type { Directory } from './tenancy.ts';
import type { LobbyRpc } from './lobby/rpc.ts';
import type { Providers } from './providers/index.ts';
import type { NoticeCategory } from './push/notice.ts';

/**
 * What the app code sees (`c.env` in a household request, `env` in the jobs): the variables and secrets of the Worker, plus the
 * three storage bindings the household owns. CACHE and PHOTOS are scoped to one household (household/env.ts); SHARED_CACHE
 * is the real KV, for data keyed by place (weather, geocode) and never by family.
 * Production values are the top level of each entry's wrangler.jsonc (apps/cloud, apps/self); local values are env.local
 * (`CLOUDFLARE_ENV=local`, `wrangler --env local`). Dev secrets come from .dev.vars.
 */
export interface Env {
  /** This household's key-value store (its own SQLite), the KVNamespace surface the app uses. */
  CACHE: KVNamespace;
  /** This household's objects in the shared bucket (household/photos.ts). */
  PHOTOS: R2Bucket;
  /** The real KV: place-keyed caches only (weather, geocode). */
  SHARED_CACHE: KVNamespace;
  /** Rate limit bindings. Optional: a counter in the household's database is used when absent (lib/ratelimit.ts). */
  LOGIN_LIMIT?: RateLimit;
  PAIR_LIMIT?: RateLimit;
  /** secret: HMAC key for session tokens, codes and the household tags */
  SESSION_KEY: string;
  /** production | staging | local. local = mocks and the fixed clock, served on localhost only (front/app.ts). staging is a hosted
   *  non-production Worker: every check that is not `=== 'local'` treats it as production (mocks refused, secure cookies). */
  ENV: 'local' | 'production' | 'staging';
  /** The public origin of the app (production: the hosted address). */
  PUBLIC_ORIGIN: string;
  /** Anything but `mock` is a real adapter. `mock` and CLOCK=fixed are refused unless ENV=local (getProviders).
   *  builtin: the household's own calendar, plus Google when a client is configured; `google` is an alias of it. */
  CALENDAR_PROVIDER: 'mock' | 'builtin' | 'google';
  TASKS_PROVIDER: 'mock' | 'google';
  WEATHER_PROVIDER: 'mock' | 'open-meteo';
  IDENTITY_PROVIDER: 'mock' | 'google';
  RECIPE_EXTRACTOR: 'mock' | 'workers-ai' | 'claude';
  PAGE_FETCHER: 'mock' | 'fetch';
  CLOCK: 'fixed' | 'system';
  /** secrets, only needed when IDENTITY_PROVIDER=google (`npm run secrets`) */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Workers AI binding (production only: env.local has no AI binding, so the extractor is the mock there) */
  AI?: Ai;
  /** Optional native push notification credentials (APNs ES256 .p8 key + FCM HTTP v1 service account). */
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_PRIVATE_KEY?: string;
  APNS_BUNDLE_ID?: string;
  APNS_SANDBOX?: string;
  FCM_PROJECT_ID?: string;
  FCM_CLIENT_EMAIL?: string;
  FCM_PRIVATE_KEY?: string;
}

/**
 * What the front and the household host see: the Worker's own bindings. Only the front (front/app.ts) and the Durable Object
 * (household/do.ts) take this; the app code gets the scoped Env above.
 */
export interface HostEnv extends Omit<Env, 'CACHE'> {
  /** One Durable Object per household: HOUSEHOLD.idFromName(<household id>). */
  HOUSEHOLD: DurableObjectNamespace;
  /** The lobby: state that exists before a household is known (lobby/do.ts). */
  LOBBY: DurableObjectNamespace;
  /** The built app, served by the front for any request the household's gate lets through. */
  ASSETS: Fetcher;
  /** Who sends the sign-in email: `none` (email sign-in off; the self-hosted default), `console` (local only) or `resend`. */
  MAILER?: 'none' | 'console' | 'resend';
  /** secret, with MAILER=resend: the Resend API key */
  EMAIL_API_KEY?: string;
  /** with MAILER=resend: the sender, e.g. "Mantle <sign-in@example.com>" */
  EMAIL_FROM?: string;
  /** secret, "address:123456": one shared review/test account whose email code is fixed (front/email.ts). Unset: none. */
  REVIEWER_LOGIN?: string;
  /** secret: the bearer token of the operator routes (routes/operator.ts). Unset: those routes do not exist (404). */
  OPERATOR_TOKEN?: string;
  /** Optional Sign in with Apple OIDC credentials (web Services ID + native iOS Bundle ID). */
  APPLE_CLIENT_ID?: string;
  APPLE_BUNDLE_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  /** Optional Universal Links / Android App Links association config for native mobile apps. */
  APPLE_APP_ID?: string;
  ANDROID_APP_PACKAGE?: string;
  ANDROID_APP_SHA256?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    db: Db;
    /** The household this Durable Object serves (its id, set by the front). */
    householdId: string;
    /** Set on a demo household (household/do.ts createDemo), null on every real one. */
    demo: DemoInfo | null;
    /** The host's notice category (push/notice.ts), null when it declares none. */
    notice: NoticeCategory | null;
    /** The household's settings and members, read from its database for this request (household.ts). Not set up: a placeholder. */
    household: HouseholdConfig;
    providers: Providers;
    /** null when the request has no valid session (only possible on public paths) */
    session: Session | null;
    /** Who belongs where (tenancy.ts): the member routes claim and release addresses through it. */
    directory: Directory;
    /** The lobby (lobby/rpc.ts): invites and rate limits live there, not in the household. */
    lobby: LobbyRpc;
    /** What the household may add and use (entitlements/plan.ts): pushed by the control plane, else the object's default. */
    plan: Entitlements;
  };
};
