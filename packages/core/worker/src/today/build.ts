import type {
  CalendarEvent, HouseholdConfig, TodayChoreMember, TodayMemory, TodayResponse, TodayWeather, WeatherHour,
} from '@fd/shared';
import { birthdayEvents, upcomingBirthdays } from '../calendar/birthdays.ts';
import { view } from '../calendar/view.ts';
import { dayBoard } from '../chores/day.ts';
import type { Db } from '../db/index.ts';
import { photos } from '../db/schema.ts';
import { addDays, dayOf, wallTime } from '../lib/time.ts';
import { dueTasks } from '../lists/store.ts';
import { mealsInRange } from '../meals/store.ts';
import { photoView } from '../photos/views.ts';
import type { Providers } from '../providers/index.ts';
import { todayHeadsUp } from './headsup.ts';
import { EVENING_HOUR, selectToday, TONIGHT_ROLLOVER_HOUR } from './now.ts';

const HOURS_SHOWN = 6;
/** The day whose dinner the Tonight card shows: today's until 8 PM in the household zone, then tomorrow's. */
export const dinnerDayOf = (now: number, tz: string): string =>
  wallTime(now, tz).h >= TONIGHT_ROLLOVER_HOUR ? addDays(dayOf(now, tz), 1) : dayOf(now, tz);

/** Does the event touch the household day? All-day ends are exclusive dates; timed ends are instants. */
function onDay(ev: CalendarEvent, day: string, tz: string): boolean {
  if (ev.all_day) return ev.start <= day && ev.end > day;
  const s = Date.parse(ev.start);
  const e = Date.parse(ev.end);
  return dayOf(s, tz) <= day && dayOf(Math.max(s, e - 1), tz) >= day;
}

/** All-day first, then by start time. */
const byDay = (a: CalendarEvent, b: CalendarEvent) =>
  Number(b.all_day) - Number(a.all_day) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title);

async function weatherFor(providers: Providers, now: number, tz: string): Promise<TodayWeather | null> {
  try {
    const w = await providers.weather.get();
    const ahead: WeatherHour[] = w.hourly.filter((h) => Date.parse(h.time) > now);
    const day = dayOf(now, tz);
    return {
      current: w.current, headline: w.summary.headline, rain_window: w.summary.rain_window,
      hours: ahead.slice(0, HOURS_SHOWN),
      day_hours: w.hourly.filter((h) => dayOf(Date.parse(h.time), tz) === day && Date.parse(h.time) > now - 3_600_000),
    };
  } catch {
    return null;
  }
}

/** Same month and day in an earlier year (newest first), else the latest photo. */
async function memory(db: Db, date: string, tz: string): Promise<TodayMemory | null> {
  const rows = await db.select().from(photos);
  if (rows.length === 0) return null;
  const md = date.slice(5);
  const year = Number(date.slice(0, 4));
  const yearOf = (ts: number) => Number(dayOf(ts, tz).slice(0, 4));
  const match = rows
    .filter((p) => p.taken_at !== null && dayOf(p.taken_at, tz).slice(5) === md && yearOf(p.taken_at) < year)
    .sort((a, b) => b.taken_at! - a.taken_at!)[0];
  if (match) return { photo: photoView(match), year: yearOf(match.taken_at!), fallback: false };
  const newest = rows.reduce((best, p) => ((p.taken_at ?? p.created_at) > (best.taken_at ?? best.created_at) ? p : best));
  return { photo: photoView(newest), year: newest.taken_at === null ? null : yearOf(newest.taken_at), fallback: true };
}

export async function buildToday(db: Db, providers: Providers, h: HouseholdConfig, name: string | null = null): Promise<TodayResponse> {
  const tz = providers.clock.timezone;
  const now = providers.clock.now();
  const date = dayOf(now, tz);
  const next = addDays(date, 1);
  const dinnerDay = dinnerDayOf(now, tz);

  // open dated to-dos: overdue, today, and tomorrow's from the evening heads-up hour
  const dueTo = wallTime(now, tz).h >= EVENING_HOUR ? next : date;
  const [range, board, meals, weather, on_this_day, heads_up, todos] = await Promise.all([
    providers.calendar.listRange(date, next),
    dayBoard(db, tz, now, date, h),
    mealsInRange(db, date, next),
    weatherFor(providers, now, tz),
    memory(db, date, tz),
    todayHeadsUp(db, now, tz, h.mealsCalendar?.times ?? {}),
    dueTasks(db, h.groceryList, date, dueTo, true, true),
  ]);

  const members: TodayChoreMember[] = h.members.flatMap((m) => {
    const p = board.progress[m.id];
    if (!p || (p.total === 0 && !m.stars)) return [];
    return [{ id: m.id, name: m.name, color: m.color, done: p.done, total: p.total, balance: m.stars ? (board.balances[m.id] ?? 0) : null }];
  });

  // Birthdays are added to the lists after the picker: the Now card is chosen from the calendar alone, as before
  const raw = range.events;
  const dinnerOn = (day: string) => meals.find((m) => m.meal === 'dinner' && m.date === day) ?? null;
  const picked = selectToday({
    now, tz, date,
    events: raw.filter((e) => onDay(e, date, tz)).sort(byDay).map((e) => view(e, h)),
    tomorrow: raw.filter((e) => onDay(e, next, tz)).sort(byDay).map((e) => view(e, h)),
    weather,
    dinnerToday: dinnerOn(date),
    dinnerTomorrow: dinnerOn(next),
    dinnerTime: h.mealsCalendar?.times?.dinner,
    headsUp: heads_up,
    chores: members,
    memory: on_this_day,
    name,
    todos: { overdue: todos.filter((t) => t.due! < date).length, today: todos.filter((t) => t.due === date).length },
    connected: !!h.calendar || h.members.some((m) => m.calendar),
  });
  return {
    date,
    events: [...picked.events, ...birthdayEvents(h, date, date)].sort(byDay),
    tomorrow: [...birthdayEvents(h, next, next), ...picked.tomorrow].sort(byDay),
    later_day: picked.later_day,
    now: picked.now,
    tonight: picked.tonight,
    weather,
    chores: { members, household: board.household },
    on_this_day,
    birthdays: upcomingBirthdays(h, date, 7),
    heads_up: picked.heads_up,
    todos,
    warnings: range.warnings,
    cached_at: range.cached_at,
  };
}
