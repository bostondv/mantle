import type { TimedMeal } from './meals.ts';
import type { Entitlements, Usage } from './plan.ts';

/** A household member. `email` is present only for adults who can sign in. */
export interface Member {
  id: string;
  name: string;
  color: string;
  email?: string;
  calendar?: string;
  /** The adult whose Google connection reads and writes `calendar`. Present with `calendar`. */
  calendarOwner?: string;
  kid?: boolean;
  stars?: boolean;
  /** 'YYYY-MM-DD' including the birth year (age is shown). Shown on the calendar and Today. */
  birthday?: string;
}

/** A section of the side bar that the family can move or hide. */
export type NavId = 'calendar' | 'lists' | 'meals' | 'chores' | 'recipes' | 'photos' | 'notes' | 'draw';

/** The family's side bar (Settings > Navigation): the sections in order, and the ones not shown. */
export interface NavSettings {
  order: NavId[];
  hidden: NavId[];
}

export interface HouseholdConfig {
  name: string;
  timezone: string;
  /** The primary member (an adult): their Google connection runs the household's Google duties. */
  primaryMember: string;
  /** Where the weather is for (Open-Meteo). Coordinates in decimal degrees. */
  location: { name: string; lat: number; lon: number };
  groceryList: string;
  /** Google Tasks list for up-for-grabs chores (synced both ways). Null or absent: not synced. */
  choresList?: string | null;
  /** Google calendar id for the family calendar (a calendar id or email). Default: 'primary'. */
  calendar?: string;
  /** Planned meals on the family calendar (Settings > Meals and groceries). Absent only in the not-set-up stand-in. */
  mealsCalendar?: MealsCalendarSettings;
  /** Side bar order and hidden sections. Absent: every section, in the app's own order. */
  nav?: NavSettings;
  /** "Allow family settings on frames" (Settings > Devices): a wall frame may change the family-safe settings. */
  frameFamilySettings?: boolean;
  members: Member[];
}

/** Planned meals on the family calendar: one event per meal slot per day, at the slot's time. */
export interface MealsCalendarSettings {
  enabled: boolean;
  /** the slots that get events */
  slots: TimedMeal[];
  /** 'HH:MM' start of each slot's event */
  times: Record<TimedMeal, string>;
  /** Google colorId '1'..'11' (10 = Basil) */
  color: string;
}

/** The app's "now". In local dev the server clock is fixed (Mon 2026-10-12 15:20), the client derives its offset from `now`. */
export interface ClockInfo {
  /** epoch ms */
  now: number;
  timezone: string;
  fixed: boolean;
}

/** A "try it without signing up" demo household: when it ends, and the host's link in the demo bar. */
export interface DemoInfo {
  expires_at: number;
  link: { label: string; href: string };
}

/** GET /api/household */
export interface HouseholdResponse extends HouseholdConfig {
  clock: ClockInfo;
  /** true when the calendar is the local mock (ENV=local): meal events can be set up without Google */
  mockCalendar: boolean;
  /** what the household may do (plan.ts): every signed-in client gets it, frames included */
  plan: Entitlements;
  /** what the household uses: for an adult only (a frame or a kid gets no usage) */
  usage?: Usage;
}

/** GET /api/clock */
export type ClockResponse = ClockInfo;

/**
 * PATCH /api/household: any of these; location replaces all three of its fields. null clears calendar, grocery_list or chores_list,
 * and puts nav back to the app's own order.
 * grocery_list is the id of a live app list (lists), never a Google Tasks id: anything else is 400.
 * meal_times sets all three slots at once. Any meal field re-syncs the planned meals on the family calendar.
 * Primary only: calendar, chores_list, the meal fields and primary_member (a transfer to another active adult, logged).
 */
export interface PatchHouseholdRequest {
  name?: string;
  primary_member?: string;
  timezone?: string;
  location?: { name: string; lat: number; lon: number };
  calendar?: string | null;
  grocery_list?: string | null;
  chores_list?: string | null;
  meals_to_calendar?: boolean;
  meals_calendar_slots?: TimedMeal[];
  meal_times?: Record<TimedMeal, string>;
  meals_color?: string;
  nav?: NavSettings | null;
  /** An adult only, never a frame. */
  frame_family_settings?: boolean;
}

/**
 * POST /api/household/members. Adults need an email; kids must not have one. calendar_owner (an adult) defaults to the
 * member themselves for an adult and to the editor for a kid; see PatchMemberRequest for who may set it.
 */
export interface CreateMemberRequest {
  name: string;
  color: string;
  kid?: boolean;
  email?: string | null;
  stars?: boolean;
  birthday?: string | null;
  calendar?: string | null;
  calendar_owner?: string | null;
}

/**
 * PATCH /api/household/members/:id. The id never changes. Removing or changing an email signs the member out everywhere.
 * calendar_owner is the adult whose Google connection reads and writes the calendar: an active adult. A non-primary adult
 * may only change their own row's calendar (or a kid's) and only name themselves as owner; the primary may name any adult.
 * A calendar without an owner uses the primary's connection.
 */
export interface PatchMemberRequest {
  name?: string;
  color?: string;
  kid?: boolean;
  email?: string | null;
  stars?: boolean;
  birthday?: string | null;
  calendar?: string | null;
  calendar_owner?: string | null;
}

/** POST /api/household/members, PATCH /api/household/members/:id. Never includes the email of anyone else. */
export interface MemberResponse {
  member: Member;
}

/** One row of household_log. `detail` never holds a member's email address (only that it was added, changed or removed). */
export interface HouseholdLogEntry {
  id: number;
  at: number;
  by: string;
  action: string;
  detail: Record<string, unknown> | null;
}

/** GET /api/household/log */
export interface HouseholdLogResponse {
  entries: HouseholdLogEntry[];
}

/** One address suggestion from GET /api/geocode. `name` is the first three parts of the address; lat/lon in decimal degrees. */
export interface GeocodeResult {
  name: string;
  lat: number;
  lon: number;
}
