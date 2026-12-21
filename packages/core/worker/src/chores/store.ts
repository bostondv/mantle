import { HTTPException } from 'hono/http-exception';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Chore, ChoreScope, CreateChoreRequest, HouseholdConfig, PatchChoreRequest } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import { memberById } from '../household.ts';
import { addDays } from '../lib/time.ts';
import { scheduledDates, type ChoreDef, type CompletionRow, type ExceptionRow } from './occurrences.ts';

const { chores, choreProfiles, exceptions, completions, starLedger } = schema;

/** A client-correctable problem. The app's onError turns it into `{error: code}` with a 422 (or 404/409). */
export class ChoreError extends HTTPException {
  constructor(code: string, status: 404 | 409 | 422 = 422) {
    super(status, { message: code });
  }
}

const rowToDef = (r: typeof chores.$inferSelect, profile_ids: string[]): ChoreDef => ({
  id: r.id, title: r.title, emoji: r.emoji, type: r.type, up_for_grabs: r.up_for_grabs, rrule: r.rrule,
  start_date: r.start_date, until_date: r.until_date, time: r.time, daypart: r.daypart, stars: r.stars, notes: r.notes, profile_ids,
});

/** Active (not archived) chores in creation order, with their profiles. */
export async function loadChores(db: Db, opts: { ids?: string[]; archived?: boolean } = {}): Promise<ChoreDef[]> {
  const where = and(
    opts.archived ? undefined : isNull(chores.archived_at),
    opts.ids ? inArray(chores.id, opts.ids) : undefined,
  );
  const rows = await db.select().from(chores).where(where).orderBy(sql`rowid`);
  if (!rows.length) return [];
  const links = await db.select().from(choreProfiles);
  const byChore = new Map<string, string[]>();
  for (const l of links) byChore.set(l.chore_id, [...(byChore.get(l.chore_id) ?? []), l.profile_id]);
  return rows.map((r) => rowToDef(r, byChore.get(r.id) ?? []));
}

export async function loadChore(db: Db, id: string): Promise<ChoreDef> {
  const [def] = await loadChores(db, { ids: [id] });
  if (!def) throw new ChoreError('not_found', 404);
  return def;
}

export const loadExceptions = (db: Db): Promise<ExceptionRow[]> => db.select().from(exceptions);

export const loadCompletions = (db: Db, from: string, to: string): Promise<CompletionRow[]> =>
  db.select().from(completions).where(and(gte(completions.date, from), lte(completions.date, to))).orderBy(asc(completions.id));

// ---- validation ----------------------------------------------------------------------------------

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Normalises and checks a full chore definition (after a create or a merge with a patch). */
export function checkDef(def: ChoreDef, h: HouseholdConfig): ChoreDef {
  const d = { ...def };
  if (!DAY.test(d.start_date) || (d.until_date && !DAY.test(d.until_date))) throw new ChoreError('bad_date');
  if (d.until_date && d.until_date < d.start_date) throw new ChoreError('until_before_start');
  if (d.time && !TIME.test(d.time)) throw new ChoreError('bad_time');
  if (d.type === 'routine') {
    if (!d.daypart) throw new ChoreError('daypart_required');
    d.time = null;
  } else {
    d.daypart = null;
  }
  d.profile_ids = [...new Set(d.profile_ids)];
  if (d.up_for_grabs) {
    if (d.profile_ids.length) throw new ChoreError('up_for_grabs_takes_no_profiles');
  } else {
    if (!d.profile_ids.length) throw new ChoreError('profile_required');
    if (d.profile_ids.some((p) => !memberById(h, p))) throw new ChoreError('unknown_profile');
  }
  if (d.rrule) {
    try {
      scheduledDates(d, [], d.start_date, addDays(d.start_date, 400));
    } catch {
      throw new ChoreError('bad_rrule');
    }
  }
  return d;
}

const newId = () => `ch-${crypto.randomUUID().slice(0, 8)}`;

function insertStatements(db: Db, def: ChoreDef, createdBy: string | null) {
  return [
    db.insert(chores).values({
      id: def.id, title: def.title, emoji: def.emoji, type: def.type, up_for_grabs: def.up_for_grabs, rrule: def.rrule,
      start_date: def.start_date, until_date: def.until_date, time: def.time, daypart: def.daypart, stars: def.stars,
      notes: def.notes, created_by: createdBy, archived_at: null,
    }),
    ...def.profile_ids.map((p) => db.insert(choreProfiles).values({ chore_id: def.id, profile_id: p })),
  ] as const;
}

const toChore = (d: ChoreDef): Chore => ({ ...d });

export async function createChore(
  db: Db, body: CreateChoreRequest, today: string, createdBy: string | null, h: HouseholdConfig,
): Promise<Chore> {
  const def = checkDef({
    id: newId(),
    title: body.title,
    emoji: body.emoji ?? null,
    type: body.type,
    up_for_grabs: body.up_for_grabs ?? false,
    rrule: body.rrule ?? null,
    start_date: body.start_date ?? today,
    until_date: body.until_date ?? null,
    time: body.time ?? null,
    daypart: body.daypart ?? null,
    stars: body.stars ?? 0,
    notes: body.notes ?? null,
    profile_ids: body.profile_ids ?? [],
  }, h);
  const [first, ...rest] = insertStatements(db, def, createdBy);
  await db.batch([first, ...rest]);
  return toChore(def);
}

const dayBefore = (d: string) => addDays(d, -1);

function applyPatch(base: ChoreDef, p: PatchChoreRequest): ChoreDef {
  const m: ChoreDef = { ...base };
  if (p.title !== undefined) m.title = p.title;
  if (p.emoji !== undefined) m.emoji = p.emoji;
  if (p.type !== undefined) m.type = p.type;
  if (p.up_for_grabs !== undefined) m.up_for_grabs = p.up_for_grabs;
  if (p.rrule !== undefined) m.rrule = p.rrule;
  if (p.start_date !== undefined) m.start_date = p.start_date;
  if (p.until_date !== undefined) m.until_date = p.until_date;
  if (p.time !== undefined) m.time = p.time;
  if (p.daypart !== undefined) m.daypart = p.daypart;
  if (p.stars !== undefined) m.stars = p.stars;
  if (p.notes !== undefined) m.notes = p.notes;
  if (p.profile_ids !== undefined) m.profile_ids = p.profile_ids;
  // switching to up-for-grabs clears the assignees unless the caller sent a list
  if (p.up_for_grabs && p.profile_ids === undefined) m.profile_ids = [];
  return m;
}

/** In-place update of every column and the profile links. */
function updateStatements(db: Db, def: ChoreDef) {
  return [
    db.update(chores).set({
      title: def.title, emoji: def.emoji, type: def.type, up_for_grabs: def.up_for_grabs, rrule: def.rrule,
      start_date: def.start_date, until_date: def.until_date, time: def.time, daypart: def.daypart, stars: def.stars, notes: def.notes,
    }).where(eq(chores.id, def.id)),
    db.delete(choreProfiles).where(eq(choreProfiles.chore_id, def.id)),
    ...def.profile_ids.map((p) => db.insert(choreProfiles).values({ chore_id: def.id, profile_id: p })),
  ] as const;
}

/**
 * Edit a chore. scope=all edits the series in place. For a repeating chore, `this` skips that day and adds an edited
 * one-off, and `following` ends the series the day before and starts an edited copy on `date`. Completions and
 * exceptions from that point move to the new copy so history stays attached. A one-off is always edited in place.
 */
export async function patchChore(
  db: Db, id: string, scope: ChoreScope, date: string | undefined, patch: PatchChoreRequest, createdBy: string | null, h: HouseholdConfig,
): Promise<{ chore: Chore; created?: Chore }> {
  const cur = await loadChore(db, id);
  let effective = scope;
  if (!cur.rrule) effective = 'all';
  else if (effective === 'following' && date && date <= cur.start_date) effective = 'all';
  if (effective !== 'all') {
    if (!date || !DAY.test(date)) throw new ChoreError('date_required');
    if (effective === 'this' && !scheduledDates(cur, await loadExceptionsFor(db, id), date, date).includes(date)) {
      throw new ChoreError('not_scheduled');
    }
  }

  if (effective === 'all') {
    const def = checkDef(applyPatch(cur, patch), h);
    const [a, ...rest] = updateStatements(db, def);
    await db.batch([a, ...rest]);
    return { chore: toChore(def) };
  }

  if (effective === 'this') {
    const merged = applyPatch(cur, { ...patch, rrule: null, until_date: null, start_date: patch.start_date ?? date });
    const def = checkDef({ ...merged, id: newId() }, h);
    const [ins, ...links] = insertStatements(db, def, createdBy);
    await db.batch([
      ins,
      ...links,
      db.insert(exceptions).values({ chore_id: id, date: date!, kind: 'skip', moved_to: null })
        .onConflictDoUpdate({ target: [exceptions.chore_id, exceptions.date], set: { kind: 'skip', moved_to: null } }),
      db.update(completions).set({ chore_id: def.id }).where(and(eq(completions.chore_id, id), eq(completions.date, date!))),
    ]);
    return { chore: toChore(cur), created: toChore(def) };
  }

  // following
  const merged = applyPatch(cur, { ...patch, start_date: patch.start_date ?? date });
  const def = checkDef({ ...merged, id: newId() }, h);
  const [ins, ...links] = insertStatements(db, def, createdBy);
  await db.batch([
    ins,
    ...links,
    db.update(chores).set({ until_date: dayBefore(date!) }).where(eq(chores.id, id)),
    db.update(completions).set({ chore_id: def.id }).where(and(eq(completions.chore_id, id), gte(completions.date, date!))),
    db.update(exceptions).set({ chore_id: def.id }).where(and(eq(exceptions.chore_id, id), gte(exceptions.date, date!))),
  ]);
  return { chore: toChore({ ...cur, until_date: dayBefore(date!) }), created: toChore(def) };
}

const loadExceptionsFor = (db: Db, id: string): Promise<ExceptionRow[]> => db.select().from(exceptions).where(eq(exceptions.chore_id, id));

/** Delete with the same scopes as an edit. `all` archives (history and ledger stay); `this` skips one day. */
export async function deleteChore(db: Db, id: string, scope: ChoreScope, date: string | undefined, now: number): Promise<void> {
  const cur = await loadChore(db, id);
  let effective = scope;
  if (!cur.rrule) effective = 'all';
  else if (effective === 'following' && date && date <= cur.start_date) effective = 'all';
  if (effective !== 'all' && (!date || !DAY.test(date))) throw new ChoreError('date_required');
  if (effective === 'all') {
    await db.update(chores).set({ archived_at: now }).where(eq(chores.id, id));
  } else if (effective === 'this') {
    await db.insert(exceptions).values({ chore_id: id, date: date!, kind: 'skip', moved_to: null })
      .onConflictDoUpdate({ target: [exceptions.chore_id, exceptions.date], set: { kind: 'skip', moved_to: null } });
  } else {
    await db.update(chores).set({ until_date: dayBefore(date!) }).where(eq(chores.id, id));
  }
}

// ---- completions -----------------------------------------------------------------------------------

export interface CompleteInput {
  chore: ChoreDef; date: string; profileId: string | null; completedBy: string | null; now: number; household: HouseholdConfig;
}

/**
 * Ticks one copy. The earner is the assigned member, or for an up-for-grabs chore whoever ticked it. Only members with
 * `stars: true` earn the chore's stars (one ledger row, ref_id = the completion id). Ticking again is a no-op.
 */
export async function completeChore(db: Db, input: CompleteInput): Promise<{ created: boolean }> {
  const { chore, date, now, household } = input;
  let earner: string | null;
  if (chore.up_for_grabs) {
    earner = input.profileId ?? input.completedBy;
    if (!earner || !memberById(household, earner)) throw new ChoreError('profile_required');
    const [existing] = await db.select().from(completions).where(and(eq(completions.chore_id, chore.id), eq(completions.date, date))).limit(1);
    if (existing) {
      if (existing.profile_id === earner) return { created: false };
      throw new ChoreError('already_done', 409);
    }
  } else {
    earner = input.profileId;
    if (!earner || !chore.profile_ids.includes(earner)) throw new ChoreError('not_assigned');
    const [existing] = await db.select().from(completions)
      .where(and(eq(completions.chore_id, chore.id), eq(completions.date, date), eq(completions.profile_id, earner))).limit(1);
    if (existing) return { created: false };
  }
  const earns = !!household.members.find((m) => m.id === earner)?.stars && chore.stars > 0;
  const by = input.completedBy ?? earner;
  const stmts = [
    db.insert(completions).values({
      chore_id: chore.id, profile_id: earner, date, completed_by: by, completed_at: now, stars_awarded: earns ? chore.stars : 0,
    }),
    ...(earns
      ? [db.insert(starLedger).values({
          profile_id: earner, delta: chore.stars, reason: 'chore', ref_id: sql`CAST(last_insert_rowid() AS TEXT)` as unknown as string, at: now, by,
        })]
      : []),
  ] as const;
  const [first, ...rest] = stmts;
  await db.batch([first, ...rest]);
  return { created: true };
}

/** Removes the tick and its ledger row. Returns false when there was nothing to undo. */
export async function uncompleteChore(db: Db, chore: ChoreDef, date: string, profileId: string | null): Promise<boolean> {
  const where = chore.up_for_grabs
    ? and(eq(completions.chore_id, chore.id), eq(completions.date, date))
    : and(eq(completions.chore_id, chore.id), eq(completions.date, date), eq(completions.profile_id, profileId ?? ''));
  const rows = await db.select({ id: completions.id }).from(completions).where(where);
  if (!rows.length) return false;
  const ids = rows.map((r) => r.id);
  await db.batch([
    db.delete(starLedger).where(and(eq(starLedger.reason, 'chore'), inArray(starLedger.ref_id, ids.map(String)))),
    db.delete(completions).where(inArray(completions.id, ids)),
  ]);
  return true;
}
