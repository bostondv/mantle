import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import type { CalendarEvent, HouseholdConfig, MealEntry, MealType, MealsCalendarSettings, TimedMeal } from '@fd/shared';
import { calendarSet } from '../calendar/calendars.ts';
import { decodeEventId, encodeEventId } from '../calendar/ids.ts';
import type { Db } from '../db/index.ts';
import { householdSettings, mealEventLinks } from '../db/schema.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { addDays, dayOf, toIsoWithOffset, zonedToInstant } from '../lib/time.ts';
import type { Providers } from '../providers/index.ts';
import type { MealEventMark } from '../providers/types.ts';
import { mealsCalendarOf } from './settings.ts';
import { mealsInRange } from './store.ts';

/**
 * Planned meals on the family calendar (Settings: meals_to_calendar). One event per day and meal slot, however many
 * dishes the slot holds, at the slot's time, coloured meals_color. Off unless the setting is on and the slot is enabled.
 *
 *  - syncMealSlots: after a meal change (PUT, DELETE, PATCH on /api/meals). Syncs the slot the change touched.
 *  - resyncMealsCalendar: after a meal setting changes. Every linked slot from today on, and with the setting on the
 *    next BACKFILL_DAYS days of the enabled slots.
 *  - syncMealsToCalendar: the cron pass. Retries every pending link (a write or a removal that Google refused).
 *
 * Best effort throughout: a Google failure is logged (status only) and leaves the link pending, and nothing here throws,
 * so the meal request that caused it still succeeds. Past events are kept when the setting or a slot is turned off.
 */

/** Days after today that a Settings change backfills (today is included). */
const BACKFILL_DAYS = 14;
const MIN_MINUTES = 30;
const MAX_MINUTES = 90;
/** An event for free text or a recipe without a time. */
const DEFAULT_MINUTES = 45;

export interface MealSyncContext {
  db: Db;
  providers: Providers;
  /** the household: the family calendar is its `calendar`, else the account's primary */
  household: HouseholdConfig;
  /** PUBLIC_ORIGIN, for the link in each event's description */
  origin: string;
}

/** One meal slot: a day and a meal. Each has at most one family calendar event. */
export interface SlotKey {
  date: string;
  meal: TimedMeal;
}

type Link = typeof mealEventLinks.$inferSelect;

const keyWhere = (k: SlotKey) => and(eq(mealEventLinks.date, k.date), eq(mealEventLinks.meal, k.meal));

let warnedNotConnected = false;

/** Logs a failure with its status only, never a body, token or id. A missing Google connection is logged once per isolate. */
function logFailure(err: unknown): void {
  if (err instanceof GoogleNotConnected) {
    if (!warnedNotConnected) {
      warnedNotConnected = true;
      console.warn('meal calendar: Google is not connected, the writes wait for it');
    }
    return;
  }
  console.error('meal calendar sync failed', err instanceof Error ? err.message : 'unknown');
}

async function loadSettings(db: Db): Promise<MealsCalendarSettings> {
  const row = await db.select().from(householdSettings).where(eq(householdSettings.id, 1)).get();
  return mealsCalendarOf(row);
}

const todayOf = (ctx: MealSyncContext) => dayOf(ctx.providers.clock.now(), ctx.providers.clock.timezone);

/** Syncs the slots a meal change touched. Never throws. */
export function syncMealSlots(ctx: MealSyncContext, slots: { date: string; meal: MealType }[]): Promise<void> {
  // 'other' has no time of day, so it never has an event
  return applySlots(ctx, slots.filter((k): k is SlotKey => k.meal !== 'other'));
}

/** The cron pass: retries every pending link. Never throws. */
export async function syncMealsToCalendar(ctx: MealSyncContext): Promise<void> {
  try {
    const pending = await ctx.db.select({ date: mealEventLinks.date, meal: mealEventLinks.meal }).from(mealEventLinks).where(isNull(mealEventLinks.synced_at)).all();
    await applySlots(ctx, pending);
  } catch (err) {
    logFailure(err);
  }
}

/**
 * After a meal setting changed: every linked slot from today on (a turned-off setting or slot removes its future events,
 * a new time or colour rewrites them), and with the setting on, the enabled slots of the next BACKFILL_DAYS days.
 * Never throws.
 */
export async function resyncMealsCalendar(ctx: MealSyncContext): Promise<void> {
  try {
    const today = todayOf(ctx);
    const s = await loadSettings(ctx.db);
    const linked = await ctx.db.select({ date: mealEventLinks.date, meal: mealEventLinks.meal }).from(mealEventLinks).where(gte(mealEventLinks.date, today)).all();
    const window: SlotKey[] = s.enabled
      ? Array.from({ length: BACKFILL_DAYS + 1 }, (_, i) => addDays(today, i)).flatMap((date) => s.slots.map((meal) => ({ date, meal })))
      : [];
    await applySlots(ctx, [...linked, ...window]);
  } catch (err) {
    logFailure(err);
  }
}

/** Syncs each slot against its entries and its link. Never throws: a failed slot is marked pending and the rest carry on. */
async function applySlots(ctx: MealSyncContext, input: SlotKey[]): Promise<void> {
  const slots = [...new Map(input.map((k) => [`${k.date}|${k.meal}`, k])).values()];
  if (!slots.length) return;
  try {
    const s = await loadSettings(ctx.db);
    const today = todayOf(ctx);
    const dates = slots.map((k) => k.date).sort();
    const from = dates[0]!;
    const to = dates[dates.length - 1]!;
    const entries = await mealsInRange(ctx.db, from, to);
    const links = await ctx.db
      .select()
      .from(mealEventLinks)
      .where(and(gte(mealEventLinks.date, from), lte(mealEventLinks.date, to)))
      .all();
    for (const k of slots) {
      const link = links.find((l) => l.date === k.date && l.meal === k.meal);
      const dishes = entries.filter((e) => e.date === k.date && e.meal === k.meal);
      try {
        await applyOne(ctx, s, today, k, dishes, link);
      } catch (err) {
        logFailure(err);
        await markPending(ctx, k, link);
      }
    }
  } catch (err) {
    logFailure(err);
  }
}

/** One slot's desired state: an event when the setting and slot are on and the slot has dishes, else none. */
async function applyOne(ctx: MealSyncContext, s: MealsCalendarSettings, today: string, k: SlotKey, dishes: MealEntry[], link: Link | undefined): Promise<void> {
  const on = s.enabled && s.slots.includes(k.meal);
  // a past slot is never removed by turning the setting or the slot off: its event stays, only a pending link is dropped
  if (!on && k.date < today) {
    if (link && link.synced_at === null) await ctx.db.delete(mealEventLinks).where(keyWhere(k));
    return;
  }
  if (on && dishes.length) return upsertEvent(ctx, s, k, dishes, link);
  return removeEvent(ctx, k, link);
}

/** Deletes the slot's event (if it has one) and its link. A refused delete throws, leaving the link pending. */
async function removeEvent(ctx: MealSyncContext, k: SlotKey, link: Link | undefined): Promise<void> {
  if (!link) return;
  if (link.event_id) await ctx.providers.calendar.remove(encodeEventId(link.calendar_id, link.event_id));
  await ctx.db.delete(mealEventLinks).where(keyWhere(k));
}

/** Creates the slot's event, or updates the linked one. An event deleted in Google makes the update return null: a new one is created. */
async function upsertEvent(ctx: MealSyncContext, s: MealsCalendarSettings, k: SlotKey, dishes: MealEntry[], link: Link | undefined): Promise<void> {
  const cal = ctx.providers.calendar;
  const plan = planEvent(k, dishes, s, ctx.providers.clock.timezone, ctx.origin);
  const mark: MealEventMark = { colorId: s.color, key: `${k.date}:${k.meal}` };
  let ev: CalendarEvent | null = null;
  if (link?.event_id) ev = await cal.update(encodeEventId(link.calendar_id, link.event_id), plan, undefined, undefined, mark);
  ev ??= await cal.create(plan, mark);
  const ref = decodeEventId(ev.id);
  if (!ref) throw new Error('meal event id not readable');
  const now = ctx.providers.clock.now();
  await ctx.db
    .insert(mealEventLinks)
    .values({ date: k.date, meal: k.meal, calendar_id: ev.calendar_id, event_id: ref.eventId, synced_at: now })
    .onConflictDoUpdate({
      target: [mealEventLinks.date, mealEventLinks.meal],
      set: { calendar_id: ev.calendar_id, event_id: ref.eventId, synced_at: now },
    });
}

/** Keeps the link and marks it for the cron. A slot with no link yet gets a pending row with no event (the create retries). */
async function markPending(ctx: MealSyncContext, k: SlotKey, link: Link | undefined): Promise<void> {
  try {
    await ctx.db
      .insert(mealEventLinks)
      .values({
        date: k.date,
        meal: k.meal,
        calendar_id: link?.calendar_id ?? calendarSet(ctx.household).family,
        event_id: link?.event_id ?? null,
        synced_at: null,
      })
      .onConflictDoUpdate({ target: [mealEventLinks.date, mealEventLinks.meal], set: { synced_at: null } });
  } catch (err) {
    logFailure(err);
  }
}

/**
 * The event for a slot: its dishes as one title ("🍝 Rigatoni + 🥗 Salad"), the slot's time, and a duration of the longest
 * recipe's total time clamped to 30-90 minutes (45 when no dish has one). The description links each recipe.
 */
function planEvent(k: SlotKey, dishes: MealEntry[], s: MealsCalendarSettings, tz: string, origin: string) {
  const [hh, mm] = s.times[k.meal].split(':').map(Number) as [number, number];
  const start = zonedToInstant(k.date, hh, mm, tz);
  const totals = dishes.map((d) => d.total_minutes).filter((n): n is number => n !== null && n > 0);
  const minutes = totals.length ? Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.max(...totals))) : DEFAULT_MINUTES;
  const recipes = dishes.filter((d) => d.recipe_id).map((d) => `${origin}/recipes/${d.recipe_id}`);
  return {
    title: dishes.map((d) => (d.emoji ? `${d.emoji} ${d.title}` : d.title)).join(' + '),
    notes: `Planned in the family dashboard: ${recipes.length ? recipes.join(' ') : `${origin}/meals`}`,
    start: toIsoWithOffset(start, tz),
    end: toIsoWithOffset(start + minutes * 60_000, tz),
    all_day: false,
    member_ids: [],
  };
}
