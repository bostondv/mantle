import type { Context } from 'hono';
import type { HouseholdConfig } from '@fd/shared';
import type { Db } from '../db/index.ts';
import type { AppEnv, Env } from '../env.ts';
import { GoogleApiError } from '../google/api.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { tasksForMember } from '../providers/index.ts';
import type { Clock, TasksProvider } from '../providers/types.ts';

/**
 * What the Google Tasks syncs (lists/sync.ts, chores/member-sync.ts) and their routes need: the bindings, the household
 * (who is primary, the chores list) and the app clock. Google timestamps are compared with the app's, so every
 * app-side time comes from `clock`.
 */
export interface SyncCtx {
  env: Env;
  db: Db;
  household: HouseholdConfig;
  clock: Clock;
  /** Test seam: the Tasks provider of a member. Without it, the configured one (providers/index.ts tasksForMember). */
  tasks?: (member: string) => TasksProvider;
}

/** The Tasks provider of one adult's Google (or its mock in ENV=local). */
export const tasksOf = (ctx: SyncCtx, member: string): TasksProvider =>
  ctx.tasks ? ctx.tasks(member) : tasksForMember(ctx.env, ctx.db, ctx.clock, ctx.household, member);

export const ctxOf = (c: Context<AppEnv>): SyncCtx => ({ env: c.env, db: c.var.db, household: c.var.household, clock: c.var.providers.clock });

/** Shown on a binding that stopped because the member's Google is not connected. The pass resumes it when they connect. */
export const DISCONNECTED = 'Google is not connected. Connect Google in Settings to resume syncing.';
/** Shown on a binding whose Google list no longer exists. It stays stopped until the member chooses a list again. */
export const LIST_GONE = 'This Google list is no longer in Google Tasks. Choose a list in Settings to start syncing again.';

/** The Google list a pass named is not there any more. */
export class ListGone extends Error {
  constructor() {
    super('google list gone');
    this.name = 'ListGone';
  }
}

/**
 * disconnected and list_gone stop a binding until someone acts (the member reconnects, or chooses a list). transient is
 * a failure to retry on the next pass.
 */
export type Failure = 'disconnected' | 'list_gone' | 'transient';

export function failureOf(err: unknown): Failure {
  if (err instanceof GoogleNotConnected) return 'disconnected';
  if (err instanceof ListGone) return 'list_gone';
  if (err instanceof GoogleApiError) {
    if (err.status === 401) return 'disconnected';
    if (err.status === 404) return 'list_gone';
  }
  return 'transient';
}

/** The message a stopped binding shows, or null for a transient failure (which does not stop anything). */
export const failureMessage = (f: Failure): string | null => (f === 'disconnected' ? DISCONNECTED : f === 'list_gone' ? LIST_GONE : null);

/** Logs a transient failure without a body, token or id. GoogleApiError messages carry only the service and status. */
export function logTransient(what: string, err: unknown): void {
  console.error(`${what} failed`, err instanceof Error ? err.message : 'unknown');
}
