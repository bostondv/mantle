import { and, eq, gte, lte } from 'drizzle-orm';
import type { ChoresSyncStatus, PatchTaskRequest } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { Env } from '../env.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { loadHousehold } from '../household.ts';
import { addDays, dayOf } from '../lib/time.ts';
import type { Providers } from '../providers/index.ts';
import type { TaskChange } from '../providers/types.ts';
import { loadInput } from './day.ts';
import { LATE_LOOKBACK_DAYS, occurrencesForDay, scheduledDates, type ChoreDef, type ExceptionRow } from './occurrences.ts';
import { createChore, loadChores, loadExceptions } from './store.ts';

/**
 * Optional two-way sync of up-for-grabs household chores with one Google Tasks list. Off unless
 * household_settings.chores_list is set. Only chores of type 'chore' that are up for grabs: routines and assigned chores
 * never sync. The app stays the source of truth for stars, so a Google completion is recorded with no stars and no
 * ledger row.
 *
 *  - syncChoresToTasks: the cron pass (every 5 minutes). Pulls Google changes since the last pass (KV chores-sync:last),
 *    then pushes: pending writes are retried, today's open copies get a task, and open links that no longer match the
 *    board are removed. Pull runs first so a task deleted in Google is not recreated in the same pass.
 *  - afterTick, afterRename, afterRemoved, moveLinks: immediate writes from the chore routes. Best effort: a failed
 *    Google write leaves the link pending (synced_at null) for the next pass, and never fails the request.
 */

const { choreTaskLinks, completions, exceptions, householdSettings } = schema;

export const CHORES_SYNC_KEYS = { last: 'chores-sync:last', error: 'chores-sync:error' } as const;
/** The notes on every task this sync creates. Unlinked tasks carrying it are ours (an orphan), so they are not imported. */
export const SYNC_NOTE = 'From the family dashboard';
const GOOGLE_BY = 'google-tasks';
const LIST_MISSING = 'The chores list is no longer in Google Tasks. Choose a list in Settings to start syncing again.';

/** KV chores-sync:error. Syncing to `list` stops until the setting names another list. */
export interface SyncError {
  list: string;
  message: string;
  /** epoch ms */
  at: number;
}

export type ChoresSyncResult = 'off' | 'stopped' | 'list_missing' | 'not_connected' | 'failed' | 'ok';

type Link = typeof choreTaskLinks.$inferSelect;

export const taskTitle = (c: { title: string; emoji: string | null }) => (c.emoji ? `${c.emoji} ${c.title}` : c.title);
const keyOf = (choreId: string, date: string) => `${choreId}|${date}`;
const linkWhere = (l: Pick<Link, 'chore_id' | 'date'>) => and(eq(choreTaskLinks.chore_id, l.chore_id), eq(choreTaskLinks.date, l.date));

let warnedNotConnected = false;

/** Logs a failure without a body, token or id. A missing Google connection is logged once per isolate. */
function logFailure(err: unknown): void {
  if (err instanceof GoogleNotConnected) {
    if (!warnedNotConnected) {
      warnedNotConnected = true;
      console.warn('chores sync: Google is not connected, skipping');
    }
    return;
  }
  console.error('chores sync failed', err instanceof Error ? err.message : 'unknown');
}

/** GET /api/google/status: the last pass, and the error when it stopped syncing to `list` (the chosen list). */
export async function choresSyncStatus(kv: KVNamespace, list: string | null): Promise<ChoresSyncStatus> {
  if (!list) return { last: null, error: null };
  const last = Number(await kv.get(CHORES_SYNC_KEYS.last)) || null;
  const err = await kv.get<SyncError>(CHORES_SYNC_KEYS.error, 'json');
  return { last, error: err?.list === list ? err.message : null };
}

/** The list the setting names, or null when sync is off. */
async function chosenList(db: Db): Promise<string | null> {
  const [s] = await db.select({ list: householdSettings.chores_list }).from(householdSettings).where(eq(householdSettings.id, 1));
  return s?.list ?? null;
}

/** True when a Google 404 stopped syncing to `list`. A flag for another list is stale (the setting changed), so it is cleared. */
async function stoppedFor(kv: KVNamespace, list: string): Promise<boolean> {
  const err = await kv.get<SyncError>(CHORES_SYNC_KEYS.error, 'json');
  if (!err) return false;
  if (err.list === list) return true;
  await kv.delete(CHORES_SYNC_KEYS.error);
  return false;
}

/** The list to write to now, or null when sync is off or stopped. */
async function writableList(env: Env, db: Db): Promise<string | null> {
  const list = await chosenList(db);
  return list && !(await stoppedFor(env.CACHE, list)) ? list : null;
}

async function isDone(db: Db, choreId: string, date: string): Promise<boolean> {
  const [row] = await db.select({ id: completions.id }).from(completions)
    .where(and(eq(completions.chore_id, choreId), eq(completions.date, date))).limit(1);
  return !!row;
}

/** Writes one link's task state. A failure leaves the link pending; a task Google no longer has drops its link. */
async function writeTask(providers: Providers, db: Db, link: Link, patch: PatchTaskRequest, now: number): Promise<void> {
  try {
    const item = await providers.tasks.update(link.list_id, link.task_id, patch);
    if (item) await db.update(choreTaskLinks).set({ synced_at: now }).where(linkWhere(link));
    else await db.delete(choreTaskLinks).where(linkWhere(link));
  } catch (err) {
    logFailure(err);
    await db.update(choreTaskLinks).set({ synced_at: null }).where(linkWhere(link));
  }
}

/** Guards an immediate write: a failure is logged and the request carries on. */
async function bestEffort(fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    logFailure(err);
  }
}

/** Ticking (done = true) or unticking an up-for-grabs copy moves its open or done task with it. */
export async function afterTick(env: Env, db: Db, providers: Providers, choreId: string, date: string, done: boolean): Promise<void> {
  await bestEffort(async () => {
    const list = await writableList(env, db);
    if (!list) return;
    const [link] = await db.select().from(choreTaskLinks)
      .where(and(eq(choreTaskLinks.chore_id, choreId), eq(choreTaskLinks.date, date), eq(choreTaskLinks.list_id, list)));
    if (link) await writeTask(providers, db, link, { completed: done }, providers.clock.now());
  });
}

/** A new title or emoji renames the open tasks of this chore. */
export async function afterRename(env: Env, db: Db, providers: Providers, chore: Pick<ChoreDef, 'id' | 'title' | 'emoji'>): Promise<void> {
  await bestEffort(async () => {
    const list = await writableList(env, db);
    if (!list) return;
    const links = await db.select().from(choreTaskLinks)
      .where(and(eq(choreTaskLinks.chore_id, chore.id), eq(choreTaskLinks.list_id, list)));
    for (const l of links) {
      if (await isDone(db, l.chore_id, l.date)) continue;
      await writeTask(providers, db, l, { title: taskTitle(chore) }, providers.clock.now());
    }
  });
}

/** Archiving or deleting removes the open tasks of the copies in `range` (all of them when it is empty). */
export async function afterRemoved(
  env: Env, db: Db, providers: Providers, choreId: string, range: { from?: string; to?: string } = {},
): Promise<void> {
  await bestEffort(async () => {
    const list = await writableList(env, db);
    if (!list) return;
    const links = await db.select().from(choreTaskLinks).where(and(
      eq(choreTaskLinks.chore_id, choreId),
      eq(choreTaskLinks.list_id, list),
      range.from ? gte(choreTaskLinks.date, range.from) : undefined,
      range.to ? lte(choreTaskLinks.date, range.to) : undefined,
    ));
    for (const l of links) {
      if (await isDone(db, l.chore_id, l.date)) continue;
      try {
        await providers.tasks.remove(list, l.task_id);
        await db.delete(choreTaskLinks).where(linkWhere(l));
      } catch (err) {
        logFailure(err); // the link stays; the next pass removes it
      }
    }
  });
}

/** A "this" or "following" edit gives the copies in the range to the new chore, so their tasks stay attached. */
export async function moveLinks(db: Db, fromId: string, toId: string, range: { from: string; to?: string }): Promise<void> {
  await db.update(choreTaskLinks).set({ chore_id: toId }).where(and(
    eq(choreTaskLinks.chore_id, fromId),
    gte(choreTaskLinks.date, range.from),
    range.to ? lte(choreTaskLinks.date, range.to) : undefined,
  ));
}

/**
 * The cron pass (every 5 minutes; wired in index.ts). Never throws: the result says what happened. A list that Google
 * no longer has stops syncing (KV chores-sync:error) until the setting changes.
 */
export async function syncChoresToTasks(env: Env, db: Db, providers: Providers): Promise<ChoresSyncResult> {
  const list = await chosenList(db);
  if (!list) return 'off';
  if (await stoppedFor(env.CACHE, list)) return 'stopped';
  const now = providers.clock.now();
  try {
    if (!(await providers.tasks.lists()).some((l) => l.id === list)) {
      const err: SyncError = { list, message: LIST_MISSING, at: now };
      await env.CACHE.put(CHORES_SYNC_KEYS.error, JSON.stringify(err));
      return 'list_missing';
    }
    const since = Number(await env.CACHE.get(CHORES_SYNC_KEYS.last)) || null;
    await pullChanges(db, providers, list, since, now);
    await pushOpen(db, providers, list, now);
    await env.CACHE.put(CHORES_SYNC_KEYS.last, String(now));
    return 'ok';
  } catch (err) {
    logFailure(err);
    return err instanceof GoogleNotConnected ? 'not_connected' : 'failed';
  }
}

/** Google to the app: every task changed since the last pass. */
async function pullChanges(db: Db, providers: Providers, list: string, since: number | null, now: number): Promise<void> {
  const changes = await providers.tasks.changes(list, since);
  if (!changes.length) return;
  const links = await db.select().from(choreTaskLinks).where(eq(choreTaskLinks.list_id, list));
  const byTask = new Map(links.map((l) => [l.task_id, l]));
  for (const t of changes) {
    const link = byTask.get(t.id);
    if (link) await pullLinked(db, link, t, now);
    else if (!t.deleted && !t.completed && !t.cleared && t.notes !== SYNC_NOTE && t.title.trim()) await importTask(db, providers, list, t, now);
  }
}

/** A linked task changed in Google: completed, reopened or deleted. */
async function pullLinked(db: Db, link: Link, t: TaskChange, now: number): Promise<void> {
  const [done] = await db.select().from(completions)
    .where(and(eq(completions.chore_id, link.chore_id), eq(completions.date, link.date))).limit(1);
  if (t.deleted) {
    if (!done) {
      await db.insert(exceptions).values({ chore_id: link.chore_id, date: link.date, kind: 'skip', moved_to: null })
        .onConflictDoUpdate({ target: [exceptions.chore_id, exceptions.date], set: { kind: 'skip', moved_to: null } });
    }
    await db.delete(choreTaskLinks).where(linkWhere(link));
    return;
  }
  if (t.completed || t.cleared) {
    if (!done) {
      await db.insert(completions).values({
        chore_id: link.chore_id, profile_id: null, date: link.date, completed_by: GOOGLE_BY,
        completed_at: t.updated_at || now, stars_awarded: 0,
      });
    }
    await db.update(choreTaskLinks).set({ synced_at: now }).where(linkWhere(link));
    return;
  }
  // open in Google
  if (done?.completed_by === GOOGLE_BY) {
    await db.delete(completions).where(eq(completions.id, done.id));
    await db.update(choreTaskLinks).set({ synced_at: now }).where(linkWhere(link));
  } else if (done) {
    // ticked in the app but still open in Google: the next push writes the app's state back
    await db.update(choreTaskLinks).set({ synced_at: null }).where(linkWhere(link));
  } else {
    await db.update(choreTaskLinks).set({ synced_at: now }).where(linkWhere(link));
  }
}

/** An open task nobody linked (added in Google): a one-off up-for-grabs chore, dated on its due day (or today). */
async function importTask(db: Db, providers: Providers, list: string, t: TaskChange, now: number): Promise<void> {
  const h = await loadHousehold(db);
  if (!h) return;
  const today = dayOf(now, providers.clock.timezone);
  const floor = addDays(today, -LATE_LOOKBACK_DAYS);
  // a due date older than the late lookback could never show, so it starts today instead
  const start = t.due && t.due >= floor ? t.due : today;
  try {
    const chore = await createChore(db, {
      title: t.title.trim().slice(0, 120),
      type: 'chore',
      up_for_grabs: true,
      start_date: start,
      notes: t.notes ? t.notes.slice(0, 2000) : null,
    }, today, GOOGLE_BY, h);
    await db.insert(choreTaskLinks).values({ chore_id: chore.id, date: chore.start_date, list_id: list, task_id: t.id, synced_at: now });
  } catch (err) {
    logFailure(err);
  }
}

/** The app to Google: writes pending from earlier failures, a task for each open copy today, and removal of stale links. */
async function pushOpen(db: Db, providers: Providers, list: string, now: number): Promise<void> {
  const tz = providers.clock.timezone;
  const today = dayOf(now, tz);
  const floor = addDays(today, -LATE_LOOKBACK_DAYS);
  const input = await loadInput(db, tz, floor, today);
  const open = occurrencesForDay(input, today, today).filter((o) => o.type === 'chore' && o.up_for_grabs && !o.done);
  const openKeys = new Set(open.map((o) => keyOf(o.chore_id, o.date)));
  const doneKeys = new Set(input.completions.map((c) => keyOf(c.chore_id, c.date)));

  const links = await db.select().from(choreTaskLinks).where(eq(choreTaskLinks.list_id, list));
  const byKey = new Map(links.map((l) => [keyOf(l.chore_id, l.date), l]));

  for (const l of links) {
    if (l.synced_at !== null || l.date < floor) continue;
    await writeTask(providers, db, l, { completed: doneKeys.has(keyOf(l.chore_id, l.date)) }, now);
  }

  for (const o of open) {
    if (byKey.has(keyOf(o.chore_id, o.date))) continue;
    const task = await providers.tasks.add(list, { title: taskTitle(o), notes: SYNC_NOTE, due: o.date });
    await db.insert(choreTaskLinks).values({ chore_id: o.chore_id, date: o.date, list_id: list, task_id: task.id, synced_at: now })
      .onConflictDoUpdate({ target: [choreTaskLinks.chore_id, choreTaskLinks.date], set: { list_id: list, task_id: task.id, synced_at: now } });
  }

  if (!links.length) return;
  const chores = new Map((await loadChores(db)).map((c) => [c.id, c]));
  const exc = await loadExceptions(db);
  for (const l of links) {
    const k = keyOf(l.chore_id, l.date);
    if (openKeys.has(k) || doneKeys.has(k)) continue;
    // a future copy of an active chore (an imported task due later) stays
    if (l.date > today && scheduledOn(chores.get(l.chore_id), exc, l.date)) continue;
    // past the lookback the task is left alone in Google; the link goes
    if (l.date >= floor) await providers.tasks.remove(list, l.task_id);
    await db.delete(choreTaskLinks).where(linkWhere(l));
  }
}

function scheduledOn(chore: ChoreDef | undefined, exc: ExceptionRow[], date: string): boolean {
  return !!chore && scheduledDates(chore, exc, date, date).includes(date);
}
