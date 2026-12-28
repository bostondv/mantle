// The household's background jobs (were the cron): the 5-minute sync and the nightly run. Every part of a job is isolated: a
// part that throws is logged by name and error type only (never its message, which can carry data), and the other parts still
// run. runJob never throws, so the Durable Object can always reschedule its next alarm.
import { adultsConnected, householdConnection, readAccount } from '../google/store.ts';
import type { Entitlements, HouseholdConfig } from '@fd/shared';
import type { Db } from '../db/index.ts';
import type { Env } from '../env.ts';
import { loadHousehold } from '../household.ts';
import { syncCalendarCache } from '../calendar/sync.ts';
import { syncChoresToTasks } from '../chores/sync.ts';
import { syncMemberChoreMirrors } from '../chores/member-sync.ts';
import { purgeExpiredAuth } from '../auth/cleanup.ts';
import { runBackup } from '../backup/drive.ts';
import { syncLists } from '../lists/sync.ts';
import { refreshDueFeeds } from '../calendar/feeds.ts';
import { syncMealsToCalendar } from '../meals/calendar-sync.ts';
import { purgeStaleDrafts } from '../meals/draftstore.ts';
import { recountPhotoBytes } from '../entitlements/usage.ts';
import { sweepOrphanPhotos } from '../meals/photo.ts';
import { sweepShares } from '../meals/share.ts';
import { getProviders, googleCalendarLive } from '../providers/index.ts';
import { evaluatePushTriggers, hasPushDevices } from '../push/triggers.ts';
import type { KvStore } from './kv.ts';

export type JobName = 'sync' | 'nightly' | 'ics';

export interface PartReport {
  name: string;
  ok: boolean;
  /** The error's type name when the part failed (never its message). */
  error?: string;
}

export interface JobReport {
  job: JobName;
  /** Why the job did nothing, when it did nothing (the household is not set up, or is a demo). */
  skipped?: 'not_set_up' | 'demo';
  parts: PartReport[];
}

export interface JobContext {
  db: Db;
  env: Env;
  /** The household's key-value store (the nightly purge of expired rows). */
  kv: KvStore;
  now: () => number;
  /** The household's plan: a job runs a paid part only when the plan includes it (entitlements/plan.ts). */
  plan: Entitlements;
}

const errorType = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

/** Runs every part at once; a throwing part is logged and reported, and the others are unaffected. */
async function runParts(job: JobName, parts: [string, () => Promise<unknown>][]): Promise<PartReport[]> {
  return Promise.all(
    parts.map(async ([name, fn]): Promise<PartReport> => {
      try {
        await fn();
        return { name, ok: true };
      } catch (err) {
        const error = errorType(err);
        console.error(`[job] ${job}/${name} failed: ${error}`);
        return { name, ok: false, error };
      }
    }),
  );
}

/**
 * The 5-minute sync: chores and lists to Google Tasks, member chore mirrors, planned meals to the family calendar, the
 * calendar cache. Tasks parts run only with the primary's Google connection (TASKS_PROVIDER=mock needs none); the calendar
 * cache runs only with a live Google calendar (CALENDAR_PROVIDER is not the mock and the Google client is configured).
 */
export async function runSync(ctx: JobContext): Promise<JobReport> {
  const household = await loadHousehold(ctx.db);
  if (!household) return { job: 'sync', skipped: 'not_set_up', parts: [] };
  const { db, env } = ctx;
  // providers are built once: a mock or fixed-clock configuration outside ENV=local throws here, failing the whole sync
  const providers = getProviders(env, db, household);
  // the plan decides first: a household without Google Tasks never reads its connection for them
  const tasksLive =
    ctx.plan.features.google_tasks && (env.TASKS_PROVIDER === 'mock' || (await readAccount(env.CACHE, householdConnection(household))) !== null);
  const parts: [string, () => Promise<unknown>][] = [];
  if (tasksLive) {
    parts.push(
      ['chores-tasks', () => syncChoresToTasks(env, db, providers)],
      ['lists', () => syncLists(env, db, household, providers)],
      ['member-chores', () => syncMemberChoreMirrors(env, db, household, providers)],
    );
  }
  if (ctx.plan.features.google_meals) parts.push(['meals-calendar', () => syncMealsToCalendar({ db, providers, household, origin: env.PUBLIC_ORIGIN })]);
  if (googleCalendarLive(env)) parts.push(['calendar-cache', () => syncCalendarCache(env, db, household)]);
  if (await hasPushDevices(db)) parts.push(['push-triggers', () => evaluatePushTriggers(ctx)]);
  return { job: 'sync', parts: await runParts('sync', parts) };
}

/** The ICS job: refreshes the subscriptions that are due (hourly; a failing feed backs off up to a day). */
export async function runFeeds(ctx: JobContext): Promise<JobReport> {
  const household = await loadHousehold(ctx.db);
  if (!household) return { job: 'ics', skipped: 'not_set_up', parts: [] };
  const parts = await runParts('ics', [['feeds', () => refreshDueFeeds(ctx.env, ctx.db, household, ctx.now())]]);
  return { job: 'ics', parts };
}

/**
 * The nightly run: expired sessions; expired KV rows; stale drafts; orphan photos and abandoned shares; the Drive backup (when
 * the plan includes it); and the photo_bytes total, recounted from the bucket's own listing.
 */
export async function runNightly(ctx: JobContext): Promise<JobReport> {
  const household = await loadHousehold(ctx.db);
  if (!household) return { job: 'nightly', skipped: 'not_set_up', parts: [] };
  const { db, env } = ctx;
  const parts = await runParts('nightly', [
    ['auth', () => purgeExpiredAuth(db, ctx.now())],
    ['kv', async () => ctx.kv.purgeExpired()],
    ['drafts', () => purgeStaleDrafts(db, env.PHOTOS, ctx.now())],
    ['photos', () => sweepOrphanPhotos(db, env.PHOTOS, ctx.now())],
    ['shares', () => sweepShares(env.PHOTOS, ctx.now())],
    ['backup', async () => {
      if (ctx.plan.features.google_backup) await runBackup(env, db, ctx.now());
    }],
    ['usage', () => recountPhotoBytes(db, env.PHOTOS)],
  ]);
  return { job: 'nightly', parts };
}

/** Whether any adult has a Google connection: the 5-minute sync only runs then. */
export const anyAdultConnected = adultsConnected;
