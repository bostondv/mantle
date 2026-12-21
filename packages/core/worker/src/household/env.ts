import type { Env, HostEnv } from '../env.ts';
import { KvStore, kvNamespace } from './kv.ts';
import { scopedBucket } from './photos.ts';

/**
 * The bindings one household's code may use. Built once per Durable Object: CACHE is the object's own key-value store,
 * PHOTOS is the shared bucket under this household's prefix, SHARED_CACHE is the real KV (place-keyed data only). The
 * front, the Durable Object and the Worker's own bindings (ASSETS, HOUSEHOLD, LOBBY) are not in it.
 */
export function scopedEnv(host: HostEnv, householdId: string, storage: DurableObjectStorage): Env {
  return {
    ENV: host.ENV,
    LEGACY_HOUSEHOLD_ID: host.LEGACY_HOUSEHOLD_ID,
    PUBLIC_ORIGIN: host.PUBLIC_ORIGIN,
    SESSION_KEY: host.SESSION_KEY,
    CALENDAR_PROVIDER: host.CALENDAR_PROVIDER,
    TASKS_PROVIDER: host.TASKS_PROVIDER,
    WEATHER_PROVIDER: host.WEATHER_PROVIDER,
    IDENTITY_PROVIDER: host.IDENTITY_PROVIDER,
    RECIPE_EXTRACTOR: host.RECIPE_EXTRACTOR,
    PAGE_FETCHER: host.PAGE_FETCHER,
    CLOCK: host.CLOCK,
    GOOGLE_CLIENT_ID: host.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: host.GOOGLE_CLIENT_SECRET,
    AI: host.AI,
    LOGIN_LIMIT: host.LOGIN_LIMIT,
    PAIR_LIMIT: host.PAIR_LIMIT,
    CACHE: kvNamespace(async (op) => op(new KvStore(storage.sql))),
    PHOTOS: scopedBucket(host.PHOTOS, householdId),
    SHARED_CACHE: host.SHARED_CACHE,
  };
}
