import type { CalendarEventView, CalendarWarning } from './calendar.ts';
import type { ChoreCount } from './chores.ts';
import type { DueTask } from './lists.ts';
import type { MealEntry, MealType } from './meals.ts';
import type { HeadsUpKind } from './recipes.ts';
import type { Photo } from './photos.ts';
import type { WeatherCurrent, WeatherHour } from './weather.ts';

/** One member's chores today (the progress ring). */
export interface TodayChoreMember {
  id: string;
  name: string;
  color: string;
  /** done/total of what is due so far today (late carry-over included) */
  done: number;
  total: number;
  /** star balance for members who earn stars, else null */
  balance: number | null;
}

export interface TodayWeather {
  current: WeatherCurrent;
  headline: string;
  rain_window: { start: string; end: string; peak_precip_pct: number } | null;
  /** The next six hours after now */
  hours: WeatherHour[];
  /** Every hour from now to midnight (the timeline's weather icon per hour) */
  day_hours: WeatherHour[];
}

export interface TodayMemory {
  photo: Photo;
  /** year the photo was taken, null when unknown */
  year: number | null;
  /** no photo from an earlier year on this date: this is just the latest one */
  fallback: boolean;
}

/** Advance prep for a planned meal that has to start soon ("Marinate for 24 hours" for Tuesday's dinner). */
export interface TodayHeadsUp {
  /** meal entry id */
  entry_id: string;
  recipe_id: string;
  recipe_title: string;
  /** the planned meal's day and slot */
  date: string;
  meal: MealType;
  text: string;
  kind: HeadsUpKind;
  lead_minutes: number;
  /** epoch ms: when the prep should start (meal time minus lead) */
  start_at: number;
}

/**
 * What the Now card is about, by priority: leave soon / start cooking (1), prep due today (2), weather that changes
 * plans (3), evening heads-up (4), then the quiet states: nothing else today, all done, a free day, a household
 * with nothing connected yet.
 */
export type TodayNowKind = 'leave' | 'cook' | 'prep' | 'weather' | 'evening' | 'quiet' | 'done' | 'free' | 'setup';

/** One heads-up line under the Now card's headline. */
export interface TodayNowLine {
  tone: 'rain' | 'prep' | 'family';
  /** emoji shown before the text */
  icon: string;
  text: string;
  href?: string;
}

/** The single most useful thing for this moment (computed on the Worker so every device agrees). */
export interface TodayNow {
  kind: TodayNowKind;
  /** the small label: "Now" for something to act on, else "Today" */
  label: string;
  /** the big headline; the greeting for quiet kinds */
  title: string;
  subtitle: string | null;
  /** who it is for (member colour dot + names); null for the whole family or no one */
  who: { names: string; color: string } | null;
  /** countdown chip: the client works out "in 25 min" from `at` against its own clock */
  count: { at: number; note: string | null } | null;
  /** "Start cooking" button */
  cook: { recipe_id: string; servings: number | null } | null;
  /** up to two lower-priority things */
  lines: TodayNowLine[];
}

/** The Tonight card: dinner is always there so a missing plan is visible. */
export interface TodayTonight {
  /** tonight's dinner, or tomorrow's from 8 PM */
  day: 'today' | 'tomorrow';
  /** the planned dish; null = nothing planned */
  entry: MealEntry | null;
  /** epoch ms: when dinner is (a dinner event on the calendar, else the household's dinner time); today only */
  at: number | null;
  /** `at` is the start of a dinner event on the calendar (else the household's dinner time) */
  event: boolean;
  /** "Grandma" from a "Dinner with Grandma" event */
  with: string | null;
  /** epoch ms: when cooking has to start (at minus the recipe's total minutes), recipes only */
  start_by: number | null;
  /** the Now card is "Start cooking": the card is a slim row */
  collapsed: boolean;
}

/** A member's birthday today or coming up. */
export interface TodayBirthday {
  member_id: string;
  name: string;
  color: string;
  /** 'YYYY-MM-DD' of the next occurrence in the household zone */
  date: string;
  /** 0 = today, 1 = tomorrow, ... */
  days_until: number;
  /** the age they turn on `date` */
  age: number;
}

/**
 * GET /api/today: everything the Today screen needs, served with an ETag. Times that move (countdowns, the now-line)
 * are worked out by the client from its own clock; which thing the Now card features is picked here at request time
 * (the client polls every minute).
 */
export interface TodayResponse {
  /** household-zone day, 'YYYY-MM-DD' */
  date: string;
  /** today's events, all-day first, then by start; recurrences expanded. Leaves out the event the Now card features. */
  events: CalendarEventView[];
  /** tomorrow's events, same order. Empty when the Now card already says what is first tomorrow. */
  tomorrow: CalendarEventView[];
  /** the Later column lists tomorrow instead of today (all done for today) */
  later_day: 'today' | 'tomorrow';
  now: TodayNow;
  tonight: TodayTonight;
  weather: TodayWeather | null;
  chores: { members: TodayChoreMember[]; household: ChoreCount };
  on_this_day: TodayMemory | null;
  /** birthdays today and in the next 7 days, soonest first (ties by member order) */
  birthdays: TodayBirthday[];
  /** advance prep that should start soon, earliest first, without what the Now card features (shown in the timeline as tasks) */
  heads_up: TodayHeadsUp[];
  /**
   * Open dated to-dos: overdue, due today, and (from the evening heads-up hour) due tomorrow. By due date. The client ticks
   * them off optimistically; `due < date` is overdue.
   */
  todos: DueTask[];
  /** member calendars that could not be loaded (their events are shown as last synced, or left out when never synced) */
  warnings: CalendarWarning[];
  /** epoch ms: the oldest calendar sync the events come from (now when read live); see CalendarEventsResponse */
  cached_at: number;
}
