// The household's background jobs, as alarms. Pure: no storage, no clock reads (the caller passes `now`), so the DST
// rules are testable. The nightly slot is 03:00 on the household's wall clock; the 5-minute sync runs only while an adult
// has a Google connection.

export const FIVE_MINUTES = 5 * 60_000;
export const NIGHTLY_HOUR = 3;

export interface AlarmState {
  /** IANA zone of the household, e.g. America/Toronto. */
  timezone: string;
  /** Any adult has a Google connection: the 5-minute sync runs. */
  googleConnected: boolean;
  /** When the nightly job last ran (epoch ms), or null when it never has. */
  lastNightly: number | null;
  /** The soonest ICS subscription refresh (epoch ms), or null/absent with no subscriptions. */
  icsNextAt?: number | null;
}

/** A feed refresh that is due wakes the object at the earliest in five minutes, never in a tight loop. */
export const ICS_MIN_WAIT = FIVE_MINUTES;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
    formatters.set(timezone, f);
  }
  return f;
}

interface WallClock {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

/** The wall-clock fields of an instant in a zone. */
function wallClock(timezone: string, at: number): WallClock {
  const parts = formatterFor(timezone).formatToParts(new Date(at));
  const field = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { y: field('year'), mo: field('month'), d: field('day'), h: field('hour'), mi: field('minute') };
}

/**
 * The UTC instant at which the zone's wall clock reads y-mo-d h:mi. Each pass corrects the offset the previous guess
 * used, so a day with a DST change lands on the right hour (or the first hour after a skipped one).
 */
export function zonedInstant(timezone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let at = wall;
  for (let pass = 0; pass < 2; pass++) {
    const c = wallClock(timezone, at);
    at += wall - Date.UTC(c.y, c.mo - 1, c.d, c.h, c.mi);
  }
  return at;
}

function slotOn(timezone: string, day: { y: number; mo: number; d: number }): number {
  return zonedInstant(timezone, day.y, day.mo, day.d, NIGHTLY_HOUR, 0);
}

function shiftDay(day: { y: number; mo: number; d: number }, by: number): { y: number; mo: number; d: number } {
  const t = new Date(Date.UTC(day.y, day.mo - 1, day.d + by));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** The latest nightly slot at or before `now`. */
export function lastNightlySlot(timezone: string, now: number): number {
  const today = wallClock(timezone, now);
  const slot = slotOn(timezone, today);
  return slot <= now ? slot : slotOn(timezone, shiftDay(today, -1));
}

/** The first nightly slot strictly after `now`. */
export function nextNightlySlot(timezone: string, now: number): number {
  const today = wallClock(timezone, now);
  const slot = slotOn(timezone, today);
  return slot > now ? slot : slotOn(timezone, shiftDay(today, 1));
}

/** The next multiple of five minutes (UTC) strictly after `now`. */
export function nextFiveMinutes(now: number): number {
  return (Math.floor(now / FIVE_MINUTES) + 1) * FIVE_MINUTES;
}

/** A nightly slot has passed without a run. */
export function nightlyDue(state: AlarmState, now: number): boolean {
  return state.lastNightly === null || state.lastNightly < lastNightlySlot(state.timezone, now);
}

/** A subscription refresh is due: the soonest feed's time has passed. */
export function icsDue(state: AlarmState, now: number): boolean {
  return state.icsNextAt !== undefined && state.icsNextAt !== null && state.icsNextAt <= now;
}

/**
 * When the Durable Object should wake next: the sooner of the 5-minute sync (only with a Google connection) and the
 * nightly slot. A nightly that is already due (the object was asleep through it) is returned as `now`, so it runs at once.
 */
export function nextAlarm(state: AlarmState, now: number): number {
  const nightly = nightlyDue(state, now) ? now : nextNightlySlot(state.timezone, now);
  let next = state.googleConnected ? Math.min(nextFiveMinutes(now), nightly) : nightly;
  if (state.icsNextAt !== undefined && state.icsNextAt !== null) next = Math.min(next, Math.max(state.icsNextAt, now + ICS_MIN_WAIT));
  return next;
}
