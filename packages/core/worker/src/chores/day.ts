import type { ChoreOccurrence, ChoresResponse, HouseholdConfig } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { addDays, dayOf } from '../lib/time.ts';
import {
  LATE_LOOKBACK_DAYS, daypartAt, occurrencesForDay, progressFor, sortOccurrences, type DayInput,
} from './occurrences.ts';
import { balances } from './stars.ts';
import { loadChores, loadCompletions, loadExceptions } from './store.ts';

export const memberIds = (h: HouseholdConfig) => h.members.map((m) => m.id);

/** The data every view needs: active chores, all exceptions, and completions across [from, to]. */
export async function loadInput(db: Db, tz: string, from: string, to: string): Promise<DayInput> {
  const [chores, exceptions, completions] = await Promise.all([loadChores(db), loadExceptions(db), loadCompletions(db, from, to)]);
  return { chores, exceptions, completions, tz };
}

/** GET /api/chores?date= : the board for one day. `now` is the app clock (never Date.now()). */
export async function dayBoard(db: Db, tz: string, now: number, date: string, h: HouseholdConfig): Promise<ChoresResponse> {
  const today = dayOf(now, tz);
  const input = await loadInput(db, tz, date === today ? addDays(date, -LATE_LOOKBACK_DAYS) : date, date);
  const order = memberIds(h);
  const occurrences: ChoreOccurrence[] = sortOccurrences(occurrencesForDay(input, date, today), order);
  const daypart = daypartAt(now, tz);
  const { progress, household } = progressFor(order, occurrences, input.completions, date, date === today ? daypart : null);
  return { date, today, daypart, occurrences, balances: await balances(db, h), progress, household };
}
