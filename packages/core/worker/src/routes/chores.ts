import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type {
  ChoreOccurrence, ChoreResponse, ChoresRangeResponse, CompleteChoreResponse,
} from '@fd/shared';
import type { AppEnv } from '../env.ts';
import { dayBoard, loadInput, memberIds } from '../chores/day.ts';
import { occurrencesForRange, scheduledDates, sortOccurrences, summarizeDays } from '../chores/occurrences.ts';
import { balances } from '../chores/stars.ts';
import { afterRemoved, afterRename, afterTick, moveLinks } from '../chores/sync.ts';
import { afterMemberRemoved, afterMemberRename, afterMemberTick, moveMemberLinks } from '../chores/member-sync.ts';
import { ctxOf } from '../lists/ctx.ts';
import {
  ChoreError, completeChore, createChore, deleteChore, loadChore, patchChore, uncompleteChore,
} from '../chores/store.ts';
import { memberById } from '../household.ts';
import { actorOf } from '../meals/store.ts';
import { addDays, dayOf } from '../lib/time.ts';

/**
 * Chores, routines and completions (plan section 3). Occurrences are computed per request from the repeat rules,
 * exceptions and completions (chores/occurrences.ts); stars live in the ledger (chores/stars.ts).
 *
 *  GET    /api/chores?date=                      the day's board (default today): occurrences, balances, progress
 *  GET    /api/chores?from=&to=                  scheduled occurrences for a range (<= 62 days), no late carry-over
 *  GET    /api/chores/:id                        the chore definition (for the edit sheet)
 *  POST   /api/chores                            create a chore or routine for one or more members, or up for grabs
 *  PATCH  /api/chores/:id?scope=&date=           edit (scope this | following | all; date for this/following)
 *  DELETE /api/chores/:id?scope=&date=           delete, same scopes (all archives)
 *  POST   /api/chores/:id/complete               tick {date, profile_id, completed_by}
 *  DELETE /api/chores/:id/complete               untick (same body)
 */
export const choresRoutes = new Hono<AppEnv>();

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s)), 'bad date');
const memberId = z.string().min(1).max(64);
const scope = z.enum(['this', 'following', 'all']).default('all');
const MAX_RANGE_DAYS = 62;

const choreFields = {
  title: z.string().trim().min(1).max(120),
  emoji: z.string().max(16).nullable(),
  type: z.enum(['chore', 'routine']),
  profile_ids: z.array(memberId).max(16),
  up_for_grabs: z.boolean(),
  rrule: z.string().max(500).nullable(),
  start_date: day,
  until_date: day.nullable(),
  time: z.string().max(5).nullable(),
  daypart: z.enum(['morning', 'afternoon', 'evening']).nullable(),
  stars: z.number().int().min(0).max(100),
  notes: z.string().max(2000).nullable(),
};
const createSchema = z.object({
  title: choreFields.title,
  type: choreFields.type,
  emoji: choreFields.emoji.optional(),
  profile_ids: choreFields.profile_ids.optional(),
  up_for_grabs: choreFields.up_for_grabs.optional(),
  rrule: choreFields.rrule.optional(),
  start_date: choreFields.start_date.optional(),
  until_date: choreFields.until_date.optional(),
  time: choreFields.time.optional(),
  daypart: choreFields.daypart.optional(),
  stars: choreFields.stars.optional(),
  notes: choreFields.notes.optional(),
  added_by: memberId.nullish(),
});
const patchSchema = z.object(choreFields).partial();
const scopeQuery = z.object({ scope, date: day.optional() });
const completeSchema = z.object({ date: day, profile_id: memberId.nullish(), completed_by: memberId.nullish() });

const clockOf = (c: { var: AppEnv['Variables'] }) => c.var.providers.clock;
const sessionMember = (c: { var: AppEnv['Variables'] }) => c.var.session?.member_id ?? null;

choresRoutes.get(
  '/',
  zValidator('query', z.object({ date: day.optional(), from: day.optional(), to: day.optional() })),
  async (c) => {
    const q = c.req.valid('query');
    const { timezone: tz } = clockOf(c);
    const now = clockOf(c).now();
    if (q.from || q.to) {
      if (!q.from || !q.to || q.date) throw new ChoreError('from_and_to_required');
      if (q.to < q.from || addDays(q.from, MAX_RANGE_DAYS - 1) < q.to) throw new ChoreError('bad_range');
      const input = await loadInput(c.var.db, tz, q.from, q.to);
      const occurrences = sortOccurrences(occurrencesForRange(input, q.from, q.to), memberIds(c.var.household));
      const body: ChoresRangeResponse = { from: q.from, to: q.to, occurrences, days: summarizeDays(occurrences, q.from, q.to) };
      return c.json(body);
    }
    return c.json(await dayBoard(c.var.db, tz, now, q.date ?? dayOf(now, tz), c.var.household));
  },
);

choresRoutes.get('/:id', async (c) => {
  const def = await loadChore(c.var.db, c.req.param('id'));
  return c.json({ chore: def });
});

choresRoutes.post('/', zValidator('json', createSchema), async (c) => {
  const today = dayOf(clockOf(c).now(), clockOf(c).timezone);
  const input = c.req.valid('json');
  if (input.added_by && !memberById(c.var.household, input.added_by)) return c.json({ error: 'invalid_request', message: 'unknown member' }, 400);
  const chore = await createChore(c.var.db, input, today, actorOf(c.var.session, input.added_by), c.var.household);
  const body: ChoreResponse = { chore };
  return c.json(body, 201);
});

choresRoutes.patch('/:id', zValidator('query', scopeQuery), zValidator('json', patchSchema), async (c) => {
  const q = c.req.valid('query');
  const patch = c.req.valid('json');
  const id = c.req.param('id');
  const body: ChoreResponse = await patchChore(c.var.db, id, q.scope, q.date, patch, sessionMember(c), c.var.household);
  if (body.created) {
    // this / following: the copies from here on belong to the new chore, so their Google tasks move with them
    const range = q.scope === 'this' ? { from: q.date!, to: q.date! } : { from: q.date! };
    await moveLinks(c.var.db, id, body.created.id, range);
    await moveMemberLinks(ctxOf(c), id, body.created.id, range);
  }
  if (patch.title !== undefined || patch.emoji !== undefined) {
    await afterRename(c.env, c.var.db, c.var.providers, body.created ?? body.chore);
    await afterMemberRename(ctxOf(c), body.created ?? body.chore);
  }
  return c.json(body);
});

choresRoutes.delete('/:id/complete', zValidator('json', completeSchema), async (c) => {
  const b = c.req.valid('json');
  const chore = await loadChore(c.var.db, c.req.param('id'));
  await uncompleteChore(c.var.db, chore, b.date, b.profile_id ?? null);
  if (chore.up_for_grabs) await afterTick(c.env, c.var.db, c.var.providers, chore.id, b.date, false);
  else if (b.profile_id) await afterMemberTick(ctxOf(c), b.profile_id, chore.id, b.date, false);
  const res: CompleteChoreResponse = { occurrence: await findOccurrence(c, chore.id, b.date, b.profile_id ?? null), balances: await balances(c.var.db, c.var.household) };
  return c.json(res);
});

choresRoutes.delete('/:id', zValidator('query', scopeQuery), async (c) => {
  const q = c.req.valid('query');
  const id = c.req.param('id');
  const before = await loadChore(c.var.db, id);
  await deleteChore(c.var.db, id, q.scope, q.date, clockOf(c).now());
  // a one-off, or scope all, archives the chore; this and following end the copies from the date on
  const range = !before.rrule || q.scope === 'all' || !q.date ? {} : q.scope === 'this' ? { from: q.date, to: q.date } : { from: q.date };
  await afterRemoved(c.env, c.var.db, c.var.providers, id, range);
  await afterMemberRemoved(ctxOf(c), id, range);
  return c.json({ ok: true });
});

choresRoutes.post('/:id/complete', zValidator('json', completeSchema), async (c) => {
  const b = c.req.valid('json');
  const { timezone: tz } = clockOf(c);
  const now = clockOf(c).now();
  const chore = await loadChore(c.var.db, c.req.param('id'));
  if (b.date > dayOf(now, tz)) throw new ChoreError('future_date');
  const exceptions = (await loadInput(c.var.db, tz, b.date, b.date)).exceptions;
  if (!scheduledDates(chore, exceptions, b.date, b.date).includes(b.date)) throw new ChoreError('not_scheduled');
  const by = b.completed_by ?? sessionMember(c);
  if (by && !memberById(c.var.household, by)) throw new ChoreError('unknown_profile');
  await completeChore(c.var.db, { chore, date: b.date, profileId: b.profile_id ?? null, completedBy: by, now, household: c.var.household });
  if (chore.up_for_grabs) await afterTick(c.env, c.var.db, c.var.providers, chore.id, b.date, true);
  else if (b.profile_id) await afterMemberTick(ctxOf(c), b.profile_id, chore.id, b.date, true);
  const res: CompleteChoreResponse = {
    occurrence: await findOccurrence(c, chore.id, b.date, chore.up_for_grabs ? (b.profile_id ?? by) : (b.profile_id ?? null)),
    balances: await balances(c.var.db, c.var.household),
  };
  return c.json(res);
});

/** The occurrence of one chore/day/member after a change, so the client can replace it. */
async function findOccurrence(
  c: { var: AppEnv['Variables'] }, choreId: string, date: string, profileId: string | null,
): Promise<ChoreOccurrence | null> {
  const input = await loadInput(c.var.db, clockOf(c).timezone, date, date);
  input.chores = input.chores.filter((x) => x.id === choreId);
  const occ = occurrencesForRange(input, date, date);
  return occ.find((o) => o.profile_id === profileId) ?? occ.find((o) => o.up_for_grabs) ?? null;
}

