// Deduplicated background push triggers evaluated during the household's 5-minute sync alarm.
// Never throws: each trigger area is isolated and errors are reported safely.
import type { Db } from '../db/index.ts';
import { pushDevices } from '../db/schema.ts';
import { loadHousehold } from '../household.ts';
import type { JobContext } from '../household/jobs.ts';
import { dayBoard } from '../chores/day.ts';
import { addDays, dayOf, wallTime } from '../lib/time.ts';
import { getProviders } from '../providers/index.ts';
import { todayHeadsUp } from '../today/headsup.ts';
import { sendPushToHousehold, sendPushToMember } from './send.ts';

const MIN = 60_000;
/** Timed events starting within this window trigger a "leave soon" alert. */
export const LEAVE_SOON_WINDOW_MS = 20 * MIN;
/** Evening chore reminder window on the household's wall clock: 18:00 - 21:59. */
export const CHORE_REMINDER_START_HOUR = 18;
export const CHORE_REMINDER_END_HOUR = 22;
const DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

export interface TriggerReport {
  calendar: number;
  meals: number;
  chores: number;
  skipped?: 'not_set_up' | 'no_devices';
}

async function once(
  ctx: Pick<JobContext, 'kv' | 'now'>,
  key: string,
  at: number,
  fn: () => Promise<number>,
): Promise<number> {
  if (ctx.kv.get(key) !== null) return 0;
  const sent = await fn();
  // Use ctx.now() (real wall clock) so KvStore TTL matches storage expiry even when the app clock is fixed in ENV=local.
  ctx.kv.put(key, String(at), ctx.now() + DEDUP_TTL_MS);
  return sent;
}

/** Fast check so sync skips push evaluation completely when no mobile devices are registered. */
export async function hasPushDevices(db: Db): Promise<boolean> {
  const row = await db.select({ id: pushDevices.id }).from(pushDevices).limit(1).get();
  return row !== undefined;
}

/** Evaluates calendar "leave soon", meal prep heads-up, and evening chore reminders for one household. */
export async function evaluatePushTriggers(ctx: JobContext): Promise<TriggerReport> {
  const report: TriggerReport = { calendar: 0, meals: 0, chores: 0 };
  const household = await loadHousehold(ctx.db);
  if (!household) return { ...report, skipped: 'not_set_up' };

  if (!(await hasPushDevices(ctx.db))) return { ...report, skipped: 'no_devices' };

  const providers = getProviders(ctx.env, ctx.db, household);
  const now = providers.clock.now();
  const tz = providers.clock.timezone;
  const date = dayOf(now, tz);
  const hour = wallTime(now, tz).h;

  // 1. Calendar "leave soon" (timed non-meal events starting within 20 minutes)
  try {
    const range = await providers.calendar.listRange(date, addDays(date, 1));
    for (const ev of range.events) {
      if (ev.all_day || ev.kind === 'meal') continue;
      const startMs = Date.parse(ev.start);
      if (Number.isNaN(startMs)) continue;
      const diff = startMs - now;
      if (diff <= 0 || diff > LEAVE_SOON_WINDOW_MS) continue;

      const mins = Math.max(1, Math.round(diff / MIN));
      const body = ev.location ? `Starts in ${mins} min at ${ev.location}` : `Starts in ${mins} min`;
      const key = `push:cal:${ev.id}:${ev.start}`;
      report.calendar += await once(ctx, key, now, async () => {
        const payload = { title: ev.title, body, path: '/calendar/day', collapseId: key };
        if (ev.member_ids.length > 0) {
          let total = 0;
          for (const memberId of ev.member_ids) {
            const res = await sendPushToMember(ctx.env, ctx.db, memberId, 'calendar', payload, { now });
            total += res.sent;
          }
          return total;
        }
        const res = await sendPushToHousehold(ctx.env, ctx.db, 'calendar', payload, { now });
        return res.sent;
      });
    }
  } catch (err) {
    console.error(`[push] calendar trigger failed: ${err instanceof Error ? err.name : 'unknown'}`);
  }

  // 2. Meal prep heads-up (tonight's dinner prep due today)
  try {
    const headsUp = await todayHeadsUp(ctx.db, now, tz, household.mealsCalendar?.times ?? {});
    for (const h of headsUp) {
      if (dayOf(h.start_at, tz) !== date) continue;
      const key = `push:meal:${h.entry_id}:${h.date}:${h.text}`;
      report.meals += await once(ctx, key, now, async () => {
        const res = await sendPushToHousehold(
          ctx.env,
          ctx.db,
          'meals',
          {
            title: 'Meal prep heads-up',
            body: h.recipe_title ? `${h.text} (${h.recipe_title})` : h.text,
            path: `/recipes/${encodeURIComponent(h.recipe_id)}`,
            collapseId: `push:meal:${h.entry_id}`,
          },
          { now },
        );
        return res.sent;
      });
    }
  } catch (err) {
    console.error(`[push] meal trigger failed: ${err instanceof Error ? err.name : 'unknown'}`);
  }

  // 3. Evening chore reminder (incomplete chores assigned to a member)
  if (hour >= CHORE_REMINDER_START_HOUR && hour < CHORE_REMINDER_END_HOUR) {
    try {
      const board = await dayBoard(ctx.db, tz, now, date, household);
      for (const m of household.members) {
        const p = board.progress[m.id];
        if (!p || p.done >= p.total) continue;
        const left = p.total - p.done;
        const key = `push:chore:${m.id}:${date}`;
        report.chores += await once(ctx, key, now, async () => {
          const res = await sendPushToMember(
            ctx.env,
            ctx.db,
            m.id,
            'chores',
            {
              title: 'Evening chore reminder',
              body: `${left} chore${left === 1 ? '' : 's'} left today`,
              path: '/chores',
              collapseId: key,
            },
            { now },
          );
          return res.sent;
        });
      }
    } catch (err) {
      console.error(`[push] chore trigger failed: ${err instanceof Error ? err.name : 'unknown'}`);
    }
  }

  return report;
}
