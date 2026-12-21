import { and, eq, gte, lte } from 'drizzle-orm';
import type { BindChoreMirrorRequest, ChoreMirrorInfo, HouseholdConfig } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { Env } from '../env.ts';
import { memberById } from '../household.ts';
import { addDays, dayOf } from '../lib/time.ts';
import { DISCONNECTED, failureMessage, failureOf, ListGone, logTransient, tasksOf, type SyncCtx } from '../lists/ctx.ts';
import { googleListInUse } from '../lists/syncs.ts';
import type { Providers } from '../providers/index.ts';
import type { TaskChange, TasksProvider } from '../providers/types.ts';
import { loadInput } from './day.ts';
import { LATE_LOOKBACK_DAYS, occurrencesForDay, scheduledDates, type ChoreDef, type ExceptionRow } from './occurrences.ts';
import { SYNC_NOTE, taskTitle } from './sync.ts';
import { completeChore, createChore, loadChores, uncompleteChore } from './store.ts';

/**
 * "My chores to my Tasks" (per adult, optional): the chores assigned to that adult, mirrored into one Google Tasks list
 * they pick. The rules are the household mirror's (chores/sync.ts): only chores of type 'chore' (routines and up-for-grabs
 * chores never sync), today's and late copies only, ticks sync both ways, and a deleted task skips the copy. The app stays
 * the source of truth for stars: a tick from Google is a completion for the member, with their stars as usual.
 *
 * The state is compared, not echoed: after a successful write the link's synced_at is set, and while it is null the app's
 * copy is the one that wins (the pass writes it back). A task Google reports done or open overrides the app only when the
 * last write succeeded.
 *
 *  - syncMemberChoreMirrors: the cron pass (every 5 minutes; wired in index.ts). Pulls, then pushes.
 *  - afterMemberTick, afterMemberRename, afterMemberRemoved, moveMemberLinks: the chores routes' immediate writes.
 */

const { choreMirrors, memberChoreLinks, completions, exceptions } = schema;

type Mirror = typeof choreMirrors.$inferSelect;
type Link = typeof memberChoreLinks.$inferSelect;

const GOOGLE_BY = 'google-tasks';
export const MY_CHORES_TITLE = 'My chores';

const keyOf = (choreId: string, date: string) => `${choreId}|${date}`;
const linkWhere = (l: Pick<Link, 'member_id' | 'chore_id' | 'date'>) =>
  and(eq(memberChoreLinks.member_id, l.member_id), eq(memberChoreLinks.chore_id, l.chore_id), eq(memberChoreLinks.date, l.date));

export const toMirrorInfo = (m: Mirror): ChoreMirrorInfo => ({
  member_id: m.member_id, google_list_id: m.google_list_id, status: m.status, error: m.error, last_pulled_at: m.last_pulled_at,
});

/** The member's mirror, or undefined. */
export const choreMirrorOf = (db: Db, member: string) => db.select().from(choreMirrors).where(eq(choreMirrors.member_id, member)).get();

function scheduledOn(chore: ChoreDef | undefined, exc: ExceptionRow[], date: string): boolean {
  return !!chore && scheduledDates(chore, exc, date, date).includes(date);
}

/** A failed mirror write or pass: a disconnect or a gone list stops the mirror; anything else is retried on the next pass. */
async function mirrorFailed(ctx: SyncCtx, member: string, err: unknown): Promise<void> {
  const message = failureMessage(failureOf(err));
  if (message) await ctx.db.update(choreMirrors).set({ status: 'error', error: message }).where(eq(choreMirrors.member_id, member));
  else logTransient('chores mirror', err);
}

/** The cron pass for every mirror. A mirror stopped for a gone list waits for a new choice; one stopped for a disconnect resumes. */
export async function syncMemberChoreMirrors(env: Env, db: Db, household: HouseholdConfig, providers: Providers): Promise<void> {
  await runMirrorPass({ env, db, household, clock: providers.clock });
}

/** The pass itself (syncMemberChoreMirrors, with its context). */
export async function runMirrorPass(ctx: SyncCtx): Promise<void> {
  const { db, household } = ctx;
  for (const m of await db.select().from(choreMirrors).all()) {
    if (m.status === 'paused' || !memberById(household, m.member_id)) continue;
    if (m.status === 'error' && m.error !== DISCONNECTED) continue;
    await mirrorPass(ctx, m);
  }
}

/** One pass for one mirror: pull what changed in Google, then push. Never throws. */
async function mirrorPass(ctx: SyncCtx, m: Mirror): Promise<void> {
  const { db, clock } = ctx;
  const now = clock.now();
  const tasks = tasksOf(ctx, m.member_id);
  try {
    if (!(await tasks.lists()).some((l) => l.id === m.google_list_id)) throw new ListGone();
    const changes = (await tasks.changes(m.google_list_id, m.last_pulled_at)).sort((a, b) => a.position - b.position);
    for (const t of changes) {
      try {
        await pullChange(ctx, m.member_id, t);
      } catch (err) {
        logTransient('chores mirror change', err);
      }
    }
    await pushMirror(ctx, m.member_id, tasks, m.google_list_id);
    await db.update(choreMirrors).set({ status: 'active', error: null, last_pulled_at: now }).where(eq(choreMirrors.member_id, m.member_id));
  } catch (err) {
    await mirrorFailed(ctx, m.member_id, err);
  }
}

/** One change from Google: a linked task (completed, reopened or deleted), or a new open task to import. */
async function pullChange(ctx: SyncCtx, member: string, t: TaskChange): Promise<void> {
  const link = await ctx.db.select().from(memberChoreLinks)
    .where(and(eq(memberChoreLinks.member_id, member), eq(memberChoreLinks.task_id, t.id))).get();
  if (link) await pullLinked(ctx, member, link, t);
  else if (!t.deleted && !t.cleared && !t.completed && t.notes !== SYNC_NOTE && t.title.trim()) await importTask(ctx, member, t);
}

async function pullLinked(ctx: SyncCtx, member: string, link: Link, t: TaskChange): Promise<void> {
  const { db, household, clock } = ctx;
  const now = clock.now();
  const [done] = await db.select().from(completions)
    .where(and(eq(completions.chore_id, link.chore_id), eq(completions.date, link.date), eq(completions.profile_id, member))).limit(1);
  if (t.deleted) {
    // deleting the task skips the copy, as it does for the household mirror
    if (!done) {
      await db.insert(exceptions).values({ chore_id: link.chore_id, date: link.date, kind: 'skip', moved_to: null })
        .onConflictDoUpdate({ target: [exceptions.chore_id, exceptions.date], set: { kind: 'skip', moved_to: null } });
    }
    await db.delete(memberChoreLinks).where(linkWhere(link));
    return;
  }
  // a write of the app's is still pending: the push writes the app's state back, so Google's state does not count yet
  if (link.synced_at === null) return;
  const chore = (await loadChores(db)).find((c) => c.id === link.chore_id);
  if (!chore) {
    await db.delete(memberChoreLinks).where(linkWhere(link));
    return;
  }
  if (t.completed || t.cleared) {
    if (!done) await completeChore(db, { chore, date: link.date, profileId: member, completedBy: member, now: t.updated_at || now, household });
  } else if (done) {
    await uncompleteChore(db, chore, link.date, member);
  }
  await db.update(memberChoreLinks).set({ synced_at: now }).where(linkWhere(link));
}

/** An open task nobody linked (added in Google): a one-off chore assigned to the member, dated on its due day (or today). */
async function importTask(ctx: SyncCtx, member: string, t: TaskChange): Promise<void> {
  const { db, household, clock } = ctx;
  const now = clock.now();
  const today = dayOf(now, clock.timezone);
  const floor = addDays(today, -LATE_LOOKBACK_DAYS);
  // a due date older than the late lookback could never show, so it starts today instead
  const start = t.due && t.due >= floor ? t.due : today;
  const chore = await createChore(db, {
    title: t.title.trim().slice(0, 120),
    type: 'chore',
    profile_ids: [member],
    start_date: start,
    notes: t.notes ? t.notes.slice(0, 2000) : null,
  }, today, GOOGLE_BY, household);
  await db.insert(memberChoreLinks).values({ member_id: member, chore_id: chore.id, date: chore.start_date, task_id: t.id, synced_at: now });
}

/** Writes one link's task. A task Google no longer has drops its link. Throws on failure (the caller records it). */
async function writeLink(ctx: SyncCtx, tasks: TasksProvider, listId: string, link: Link, patch: { title?: string; completed?: boolean }): Promise<void> {
  const item = await tasks.update(listId, link.task_id, patch);
  if (item) await ctx.db.update(memberChoreLinks).set({ synced_at: ctx.clock.now() }).where(linkWhere(link));
  else await ctx.db.delete(memberChoreLinks).where(linkWhere(link));
}

/** The app to Google: writes pending from earlier failures, a task for each open copy today, and removal of stale links. */
async function pushMirror(ctx: SyncCtx, member: string, tasks: TasksProvider, listId: string): Promise<void> {
  const { db, clock } = ctx;
  const tz = clock.timezone;
  const now = clock.now();
  const today = dayOf(now, tz);
  const floor = addDays(today, -LATE_LOOKBACK_DAYS);
  const input = await loadInput(db, tz, floor, today);
  const chores = new Map(input.chores.map((c) => [c.id, c]));
  const open = occurrencesForDay(input, today, today).filter((o) => o.type === 'chore' && !o.up_for_grabs && o.profile_id === member && !o.done);
  const openKeys = new Set(open.map((o) => keyOf(o.chore_id, o.date)));
  const doneKeys = new Set(input.completions.filter((c) => c.profile_id === member).map((c) => keyOf(c.chore_id, c.date)));

  const links = await db.select().from(memberChoreLinks).where(eq(memberChoreLinks.member_id, member)).all();
  const byKey = new Map(links.map((l) => [keyOf(l.chore_id, l.date), l]));

  for (const l of links) {
    const chore = chores.get(l.chore_id);
    if (l.synced_at !== null || l.date < floor || !chore) continue;
    await writeLink(ctx, tasks, listId, l, { title: taskTitle(chore), completed: doneKeys.has(keyOf(l.chore_id, l.date)) });
  }

  for (const o of open) {
    if (byKey.has(keyOf(o.chore_id, o.date))) continue;
    const task = await tasks.add(listId, { title: taskTitle(o), notes: SYNC_NOTE, due: o.date });
    await db.insert(memberChoreLinks).values({ member_id: member, chore_id: o.chore_id, date: o.date, task_id: task.id, synced_at: now })
      .onConflictDoUpdate({
        target: [memberChoreLinks.member_id, memberChoreLinks.chore_id, memberChoreLinks.date],
        set: { task_id: task.id, synced_at: now },
      });
  }

  if (!links.length) return;
  const exc = input.exceptions;
  for (const l of links) {
    const k = keyOf(l.chore_id, l.date);
    if (openKeys.has(k) || doneKeys.has(k)) continue;
    // a future copy of an active chore (an imported task due later) stays
    if (l.date > today && scheduledOn(chores.get(l.chore_id), exc, l.date)) continue;
    // past the lookback the task is left alone in Google; the link goes
    if (l.date >= floor) await tasks.remove(listId, l.task_id);
    await db.delete(memberChoreLinks).where(linkWhere(l));
  }
}

/** Binds (or re-binds) the member's "My chores" mirror (PUT /api/me/chore-mirror). Returns the mirror, or why not. */
export async function bindChoreMirror(ctx: SyncCtx, member: string, target: BindChoreMirrorRequest): Promise<Mirror | 'not_found' | 'in_use'> {
  const { db, clock } = ctx;
  const tasks = tasksOf(ctx, member);
  const existing = await choreMirrorOf(db, member);

  let googleId: string;
  if ('create' in target) {
    googleId = (await tasks.createList(MY_CHORES_TITLE)).id;
  } else {
    googleId = target.google_list_id;
    if (!(await tasks.lists()).some((l) => l.id === googleId)) return 'not_found';
    if (await googleListInUse(ctx, member, googleId, { mirror: true })) return 'in_use';
  }

  let row: Mirror;
  if (existing && existing.google_list_id === googleId) {
    row = { ...existing, status: 'active', error: null };
    await db.update(choreMirrors).set({ status: 'active', error: null }).where(eq(choreMirrors.member_id, member));
  } else {
    // another list: the old copies are forgotten (the Google tasks stay where they are)
    if (existing) await unbindChoreMirror(db, member);
    row = { member_id: member, google_list_id: googleId, status: 'active', error: null, last_pulled_at: null, created_at: clock.now() };
    await db.insert(choreMirrors).values(row);
  }
  await mirrorPass(ctx, row);
  return (await choreMirrorOf(db, member))!;
}

/** Unlinks the mirror: its links go, the Google list stays (DELETE /api/me/chore-mirror). Returns false when there was none. */
export async function unbindChoreMirror(db: Db, member: string): Promise<boolean> {
  const existing = await choreMirrorOf(db, member);
  if (!existing) return false;
  await db.delete(memberChoreLinks).where(eq(memberChoreLinks.member_id, member));
  await db.delete(choreMirrors).where(eq(choreMirrors.member_id, member));
  return true;
}

/** The member's mirror of this copy, when it is active. A write that cannot go now is left pending for the pass. */
async function immediate(ctx: SyncCtx, member: string, link: Link, patch: { title?: string; completed?: boolean }): Promise<void> {
  const m = await choreMirrorOf(ctx.db, member);
  if (!m || m.status !== 'active') {
    await ctx.db.update(memberChoreLinks).set({ synced_at: null }).where(linkWhere(link));
    return;
  }
  try {
    await writeLink(ctx, tasksOf(ctx, member), m.google_list_id, link, patch);
  } catch (err) {
    // the link is pending either way; a disconnect or a gone list also stops the mirror
    await ctx.db.update(memberChoreLinks).set({ synced_at: null }).where(linkWhere(link));
    if (failureOf(err) === 'transient') logTransient('chores mirror write', err);
    else await mirrorFailed(ctx, member, err);
  }
}

/** A tick or an untick of an assigned copy: the member's task follows. Best effort; never throws. */
export async function afterMemberTick(ctx: SyncCtx, member: string, choreId: string, date: string, done: boolean): Promise<void> {
  const link = await ctx.db.select().from(memberChoreLinks)
    .where(and(eq(memberChoreLinks.member_id, member), eq(memberChoreLinks.chore_id, choreId), eq(memberChoreLinks.date, date))).get();
  if (link) await immediate(ctx, member, link, { completed: done });
}

/** A new title or emoji renames the open copies' tasks, for every member who has the chore on their mirror. */
export async function afterMemberRename(ctx: SyncCtx, chore: Pick<ChoreDef, 'id' | 'title' | 'emoji'>): Promise<void> {
  const links = await ctx.db.select().from(memberChoreLinks).where(eq(memberChoreLinks.chore_id, chore.id)).all();
  for (const l of links) {
    const [done] = await ctx.db.select().from(completions)
      .where(and(eq(completions.chore_id, l.chore_id), eq(completions.date, l.date), eq(completions.profile_id, l.member_id))).limit(1);
    if (!done) await immediate(ctx, l.member_id, l, { title: taskTitle(chore) });
  }
}

/** Archiving or deleting removes the open copies' tasks in `range` (all of them when it is empty), for every member. */
export async function afterMemberRemoved(ctx: SyncCtx, choreId: string, range: { from?: string; to?: string } = {}): Promise<void> {
  const links = await ctx.db.select().from(memberChoreLinks).where(eq(memberChoreLinks.chore_id, choreId)).all();
  for (const l of links) {
    if (range.from && l.date < range.from) continue;
    if (range.to && l.date > range.to) continue;
    const [done] = await ctx.db.select().from(completions)
      .where(and(eq(completions.chore_id, l.chore_id), eq(completions.date, l.date), eq(completions.profile_id, l.member_id))).limit(1);
    if (done) continue;
    const m = await choreMirrorOf(ctx.db, l.member_id);
    if (!m || m.status !== 'active') continue;
    try {
      await tasksOf(ctx, l.member_id).remove(m.google_list_id, l.task_id);
      await ctx.db.delete(memberChoreLinks).where(linkWhere(l));
    } catch (err) {
      // the link stays; the next pass removes the task
      logTransient('chores mirror remove', err);
    }
  }
}

/** A "this" or "following" edit gives the copies in the range to the new chore, so their tasks stay attached. */
export async function moveMemberLinks(ctx: SyncCtx, fromId: string, toId: string, range: { from: string; to?: string }): Promise<void> {
  await ctx.db.update(memberChoreLinks).set({ chore_id: toId }).where(and(
    eq(memberChoreLinks.chore_id, fromId),
    gte(memberChoreLinks.date, range.from),
    range.to ? lte(memberChoreLinks.date, range.to) : undefined,
  ));
}
