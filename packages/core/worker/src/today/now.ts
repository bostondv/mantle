import type {
  CalendarEventView, EventMember, MealEntry, TodayChoreMember, TodayHeadsUp, TodayMemory, TodayNow, TodayNowKind, TodayNowLine,
  TodayTonight, TodayWeather, WeatherHour,
} from '@fd/shared';
import { addDays, dayOf, wallTime, zonedToInstant } from '../lib/time.ts';

/**
 * The Today screen's two dynamic cards, picked on the Worker so the phone, the tablet and the wall frame agree:
 *  - Now: ONE primary thing by priority (1 leave soon / start cooking, 2 prep due today, 3 weather that changes plans,
 *    4 an evening heads-up), up to two lower-priority things as heads-up lines, else a quiet state.
 *  - Tonight: dinner, always present (planned dish, nothing planned, a note, or tomorrow's after 8 PM).
 * Everything the Now card features is left out of the timeline. Pure: the caller loads the data and passes the clock in.
 */

const MIN = 60_000;
/** An event with a place starting within this long is "leave soon". */
export const LEAVE_WINDOW = 45 * MIN;
/** "Start cooking" shows from this long before the start time until dinner time (plus a little) has passed. */
export const COOK_LEAD = 15 * MIN;
const COOK_GRACE = 45 * MIN;
/** From this hour the evening heads-up (tomorrow's bins, an early start tomorrow) takes the Now card. */
export const EVENING_HOUR = 19;
/** From this hour Tonight shows tomorrow's dinner. */
export const TONIGHT_ROLLOVER_HOUR = 20;
/** From this hour, with nothing left on the calendar, the day is "done". */
const DONE_HOUR = 17;
/** Tomorrow's first event starts "early" before this hour. */
const EARLY_HOUR = 9;
/** A temperature swing this big (in °C) over the rest of today is worth saying. */
const SWING_C = 10;
const FAMILY = '#7C5CFA';
const DEFAULT_DINNER = '18:00';

export interface NowInput {
  now: number;
  tz: string;
  /** household-zone day */
  date: string;
  /** today's events (all-day first), tomorrow's events: after the Worker's view() */
  events: CalendarEventView[];
  tomorrow: CalendarEventView[];
  weather: TodayWeather | null;
  /** tonight's and tomorrow's planned dinner */
  dinnerToday: MealEntry | null;
  dinnerTomorrow: MealEntry | null;
  /** the household's dinner time 'HH:MM' (when no dinner event is on the calendar) */
  dinnerTime?: string;
  headsUp: TodayHeadsUp[];
  chores: TodayChoreMember[];
  memory: TodayMemory | null;
  /** the signed-in member's first name; null for a frame (greets "everyone") */
  name: string | null;
  /** a calendar is connected (a family calendar or any member's) */
  connected: boolean;
  /** open dated to-dos: overdue and due today (a low-rank line on the Now card) */
  todos?: { overdue: number; today: number };
}

export interface NowOutput {
  now: TodayNow;
  tonight: TodayTonight;
  events: CalendarEventView[];
  tomorrow: CalendarEventView[];
  later_day: 'today' | 'tomorrow';
  heads_up: TodayHeadsUp[];
}

const startOf = (e: CalendarEventView) => Date.parse(e.start);
const endOf = (e: CalendarEventView) => Date.parse(e.end);
const isTimed = (e: CalendarEventView) => !e.all_day;

function time12(ts: number, tz: string): string {
  const w = wallTime(ts, tz);
  return `${w.h % 12 || 12}:${String(w.mi).padStart(2, '0')} ${w.h < 12 ? 'AM' : 'PM'}`;
}
/** "4 PM" for a whole hour, else "4:30 PM". */
const hourText = (ts: number, tz: string) => time12(ts, tz).replace(':00', '');

const names = (ms: EventMember[]): string | null => (ms.length ? ms.map((m) => m.name).join(' + ') : null);
const colorOf = (e: CalendarEventView) => e.members[0]?.color ?? FAMILY;
const keyOf = (h: TodayHeadsUp) => `${h.entry_id}|${h.text}`;
const BINS = /garbage|recycl|trash|\bbins?\b|compost/i;
const NOT_A_TRIP = /^(home|zoom|online|virtual|teams|meet|google meet|phone|call)\b/i;

/** "tonight's dinner" / "tomorrow's dinner" / "Thursday's dinner" for prep lines. */
function dayWord(day: string, date: string): string {
  if (day === date) return 'today';
  if (day === addDays(date, 1)) return 'tomorrow';
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
}

interface Candidate {
  rank: number;
  /** earlier targets first within a rank */
  at: number;
  kind: TodayNowKind;
  headline: Omit<TodayNow, 'kind' | 'label' | 'lines'>;
  line: TodayNowLine;
  event?: string;
  prep?: string;
}

const headline = (title: string, o: Partial<Omit<TodayNow, 'kind' | 'label' | 'lines' | 'title'>> = {}): Candidate['headline'] => ({
  title, subtitle: null, who: null, count: null, cook: null, ...o,
});

export function selectToday(i: NowInput): NowOutput {
  const { now, tz, date } = i;
  const hour = wallTime(now, tz).h;
  const timed = i.events.filter(isTimed);
  const upcoming = timed.filter((e) => startOf(e) > now);
  const allEnded = timed.length > 0 && timed.every((e) => endOf(e) <= now);

  // ---- Tonight
  const tomorrowDinner = hour >= TONIGHT_ROLLOVER_HOUR;
  const dinnerEvent = timed.find((e) => e.kind !== 'meal' && /\bdinner\b/i.test(e.title) && wallTime(startOf(e), tz).h >= 16 && wallTime(startOf(e), tz).h <= 21);
  const [dh, dm] = (/^(\d{1,2}):(\d{2})$/.exec(i.dinnerTime ?? '') ?? /^(\d{1,2}):(\d{2})$/.exec(DEFAULT_DINNER)!).slice(1).map(Number) as [number, number];
  const dinnerAt = dinnerEvent ? startOf(dinnerEvent) : zonedToInstant(date, dh, dm, tz);
  const entry = tomorrowDinner ? i.dinnerTomorrow : i.dinnerToday;
  const withWho = !tomorrowDinner && dinnerEvent ? (/\bwith\s+(.+)$/i.exec(dinnerEvent.title)?.[1]?.trim() ?? null) : null;
  const total = entry?.recipe_id ? entry.total_minutes : null;
  const tonight: TodayTonight = {
    day: tomorrowDinner ? 'tomorrow' : 'today',
    entry,
    at: tomorrowDinner ? null : dinnerAt,
    event: !tomorrowDinner && !!dinnerEvent,
    with: withWho,
    start_by: !tomorrowDinner && total ? dinnerAt - total * MIN : null,
    collapsed: false,
  };

  // ---- candidates for the Now card
  const cands: Candidate[] = [];

  // 1a. leave soon: the next timed event with a place, within 45 minutes
  const leave = upcoming.find((e) => e.kind !== 'meal' && e !== dinnerEvent && e.location && !NOT_A_TRIP.test(e.location) && startOf(e) - now <= LEAVE_WINDOW);
  if (leave) {
    const who = names(leave.members);
    const note = leave.notes?.trim() || null;
    cands.push({
      rank: 1, at: startOf(leave), kind: 'leave', event: leave.id,
      headline: headline(leave.title, {
        subtitle: `${time12(startOf(leave), tz)} at ${leave.location}`,
        who: who ? { names: who, color: colorOf(leave) } : null,
        count: { at: startOf(leave), note },
      }),
      line: { tone: 'family', icon: '🚗', text: `${leave.title} at ${time12(startOf(leave), tz)}, ${leave.location}` },
    });
  }

  // 1b. start cooking: tonight's recipe dinner, not cooked, from 15 min before the start time until dinner has passed
  if (!tomorrowDinner && entry?.recipe_id && !entry.cooked_at) {
    const startBy = dinnerAt - (total ?? 30) * MIN;
    if (now >= startBy - COOK_LEAD && now < dinnerAt + COOK_GRACE) {
      const ready = withWho ? `ready for ${withWho} at ${time12(dinnerAt, tz)}` : `dinner at ${time12(dinnerAt, tz)}`;
      cands.push({
        rank: 1, at: startBy, kind: 'cook',
        headline: headline('Time to start cooking', {
          subtitle: `${entry.title}${total ? ` · ${total} min` : ''}, ${ready}`,
          count: { at: startBy, note: null },
          cook: { recipe_id: entry.recipe_id, servings: entry.servings ?? entry.recipe_servings },
        }),
        line: { tone: 'prep', icon: '🍳', text: `Start cooking ${entry.title} by ${time12(startBy, tz)}`, href: `/recipes/${encodeURIComponent(entry.recipe_id)}` },
      });
    }
  }

  // 2. prep due today
  const prepWhen = (h: TodayHeadsUp) => `${time12(h.start_at, tz)}${h.date === date ? '' : ` for ${dayWord(h.date, date)}`}`;
  const todaysPrep = i.headsUp.filter((h) => h.start_at > now && dayOf(h.start_at, tz) === date);
  for (const h of todaysPrep) {
    cands.push({
      rank: 2, at: h.start_at, kind: 'prep', prep: keyOf(h),
      headline: headline(h.text, { subtitle: `Start by ${prepWhen(h)} (${h.recipe_title})`, count: { at: h.start_at, note: null } }),
      line: { tone: 'prep', icon: '🥣', text: `${h.text} · start by ${prepWhen(h)}`, href: `/recipes/${encodeURIComponent(h.recipe_id)}` },
    });
  }

  // 3. weather that changes plans: rain or snow over a timed event with a place, or a big swing
  const rain = i.weather?.rain_window;
  if (i.weather && rain && Date.parse(rain.end) > now) {
    const rs = Date.parse(rain.start);
    const re = Date.parse(rain.end);
    const wet = timed.filter((e) => endOf(e) > now && startOf(e) < re && endOf(e) > rs && e.location && !NOT_A_TRIP.test(e.location) && e !== dinnerEvent);
    if (wet.length) {
      const snow = i.weather.day_hours.some((h) => h.condition === 'snow' && Date.parse(h.time) >= rs - 3_600_000 && Date.parse(h.time) < re);
      const what = snow ? 'Snow' : 'Rain';
      const span = rs <= now ? `${what} until ${hourText(re, tz)}` : `${what} from ${hourText(rs, tz)} to ${hourText(re, tz)}`;
      // events that start inside the window first (they are the ones that get wet), then those already under way
      wet.sort((a, b) => Number(startOf(b) >= rs) - Number(startOf(a) >= rs) || startOf(a) - startOf(b));
      const first = wet[0]!;
      const sub = wet.length === 1 ? `${first.title} will be wet` : `${first.title} and ${wet.length - 1} more will be wet`;
      cands.push({
        rank: 3, at: Math.max(rs, now), kind: 'weather',
        headline: headline(span, { subtitle: `${sub}${first.location ? ` · ${first.location}` : ''}` }),
        line: { tone: 'rain', icon: snow ? '❄️' : '🌧️', text: `${span}: ${sub}` },
      });
    }
  }
  const swing = hour < EVENING_HOUR ? weatherSwing(i.weather) : null;
  if (swing) {
    cands.push({
      rank: 3, at: now + 1, kind: 'weather',
      headline: headline(swing.title, { subtitle: swing.sub }),
      line: { tone: 'rain', icon: swing.icon, text: `${swing.title}. ${swing.sub}` },
    });
  }

  // 4. evening: tomorrow's bins, an early start tomorrow. Garbage day is named, never timed: the title says "today" or
  // "tomorrow" and the household knows when the truck comes.
  const binTitles = (evs: CalendarEventView[]) => evs.filter((e) => e.all_day && BINS.test(e.title)).map((b) => b.title).join(' + ');
  const binsToday = binTitles(i.events);
  const binsTomorrow = binTitles(i.tomorrow);
  const early = i.tomorrow.filter((e) => isTimed(e) && e.kind !== 'meal' && wallTime(startOf(e), tz).h < EARLY_HOUR).slice(0, 2);
  const trip = i.tomorrow.find((e) => e.all_day && e.start === addDays(date, 1) && e.end > addDays(date, 2));
  const binsLine = (text: string): TodayNowLine => ({ tone: 'family', icon: '🗑️', text });
  const todayLine = binsToday ? binsLine(`${binsToday} today`) : null;
  const tomorrowLine = binsTomorrow ? binsLine(`${binsTomorrow} tomorrow`) : null;
  // the bins line is skipped as a plain line when it is the headline; once the last event is over the quiet "all done" state says it instead
  let todayPrimary = false;
  let tomorrowPrimary = false;
  if (hour >= EVENING_HOUR && !allEnded) {
    const lines = early.map((e) => `${e.title} at ${time12(startOf(e), tz)}${e.members.length ? ` (${names(e.members)})` : ''}`);
    if (early.length) {
      cands.push({
        rank: 4, at: startOf(early[0]!), kind: 'evening',
        headline: headline('Tomorrow starts early', { subtitle: lines.join(' · ') }),
        line: { tone: 'family', icon: '⏰', text: `Tomorrow starts early: ${lines.join(' · ')}` },
      });
    } else if (tomorrowLine) {
      cands.push({ rank: 4, at: now, kind: 'evening', headline: headline(`${binsTomorrow} tomorrow`), line: tomorrowLine });
      tomorrowPrimary = true;
    } else if (trip) {
      cands.push({
        rank: 4, at: now, kind: 'evening',
        headline: headline(`${trip.title} starts tomorrow`),
        line: { tone: 'family', icon: '🧳', text: `${trip.title} starts tomorrow` },
      });
    }
  } else if (hour < 12 && todayLine) {
    // garbage day, in the morning: worth a headline when nothing more important is going on
    cands.push({ rank: 4, at: now, kind: 'evening', headline: headline(`${binsToday} today`), line: todayLine });
    todayPrimary = true;
  }
  if (todayLine && !todayPrimary) cands.push({ rank: 5, at: now, kind: 'quiet', headline: headline(''), line: todayLine });
  if (tomorrowLine && !tomorrowPrimary) cands.push({ rank: 5, at: now + 1, kind: 'quiet', headline: headline(''), line: tomorrowLine });
  // dated to-dos: never a headline, a line when there is room
  const td = i.todos;
  if (td && td.overdue + td.today > 0) {
    const parts = [
      td.today ? `${td.today} to-do${td.today === 1 ? '' : 's'} due today` : '',
      td.overdue ? `${td.overdue} overdue` : '',
    ].filter(Boolean);
    cands.push({
      rank: 5, at: now + 2, kind: 'quiet', headline: headline(''),
      line: { tone: 'family', icon: '✅', text: parts.join(', '), href: '/lists' },
    });
  }

  cands.sort((a, b) => a.rank - b.rank || a.at - b.at);
  const real = cands.filter((c) => c.headline.title);
  const primary = real[0];

  // ---- the Now card
  let nowCard: TodayNow;
  let laterDay: 'today' | 'tomorrow' = 'today';
  const featuredEvents = new Set<string>();
  const featuredPrep = new Set<string>();
  const greeting = `Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${i.name ?? 'everyone'}`;
  const wx = i.weather ? `${i.weather.current.condition_text}, ${Math.round(i.weather.current.temp_c)}°.` : '';

  const extras = (skip: Candidate | undefined): Candidate[] => cands.filter((c) => c !== skip).slice(0, 2);
  const mark = (c: Candidate) => {
    if (c.event) featuredEvents.add(c.event);
    if (c.prep) featuredPrep.add(c.prep);
  };
  const quietLines = (): TodayNowLine[] => {
    const out: TodayNowLine[] = [];
    const chore = choreLine(i.chores);
    if (chore) out.push(chore);
    for (const c of cands) {
      if (out.length >= 2) break;
      mark(c);
      out.push(c.line);
    }
    return out.slice(0, 2);
  };

  if (primary) {
    const lines = extras(primary).map((c) => {
      mark(c);
      return c.line;
    });
    mark(primary);
    nowCard = { kind: primary.kind, label: 'Now', ...primary.headline, lines };
    if (primary.kind === 'cook') tonight.collapsed = true;
  } else if (!i.connected && i.events.length === 0) {
    nowCard = {
      kind: 'setup', label: 'Today', ...headline(`Welcome, ${i.name ?? 'everyone'}`, { subtitle: 'Connect Google Calendar to see the family’s day here.' }),
      lines: [
        { tone: 'family', icon: '📅', text: 'Connect Google Calendar in Settings', href: '/settings/sync' },
        { tone: 'family', icon: '＋', text: 'Add your first recipe or meal', href: '/meals' },
      ],
    };
  } else if (i.events.length === 0) {
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
    const lines: TodayNowLine[] = [];
    const chore = choreLine(i.chores);
    if (chore) lines.push(chore);
    const mem = memoryLine(i.memory);
    if (mem) lines.push(mem);
    nowCard = { kind: 'free', label: 'Today', ...headline(`A free ${weekday}`, { subtitle: `Nothing planned.${wx ? ` ${wx}` : ''}` }), lines: lines.slice(0, 2) };
  } else if (allEnded && hour >= DONE_HOUR) {
    const first = i.tomorrow.filter(isTimed).find((e) => e.kind !== 'meal');
    const day = i.tomorrow.find((e) => e.all_day);
    const sub = first
      ? `First thing tomorrow: ${first.title} at ${time12(startOf(first), tz)}${first.members.length ? ` (${names(first.members)})` : ''}.`
      : day ? `Tomorrow: ${day.title}.` : 'Nothing on tomorrow’s calendar yet.';
    const lines: TodayNowLine[] = tomorrowLine ?? todayLine ? [(tomorrowLine ?? todayLine)!] : [];
    const chore = lines.length < 2 ? choreLine(i.chores) : null;
    if (chore) lines.push(chore);
    nowCard = { kind: 'done', label: 'Today', ...headline('All done for today', { subtitle: sub }), lines };
    laterDay = 'tomorrow';
  } else {
    const next = upcoming.find((e) => e.kind !== 'meal');
    const sub = next ? `Nothing on the calendar until ${time12(startOf(next), tz)}.` : 'Nothing else on the calendar today.';
    nowCard = { kind: 'quiet', label: 'Today', ...headline(greeting, { subtitle: `${sub}${wx ? ` ${wx}` : ''}` }), lines: quietLines() };
  }

  // the Now card says what is first tomorrow: the strip under the timeline is left out
  const keepTomorrow = laterDay === 'tomorrow' || !(nowCard.kind === 'evening' && early.length);
  return {
    now: nowCard,
    tonight,
    events: i.events.filter((e) => !featuredEvents.has(e.id)),
    tomorrow: keepTomorrow ? i.tomorrow : [],
    later_day: laterDay,
    heads_up: i.headsUp.filter((h) => !featuredPrep.has(keyOf(h))),
  };
}

function choreLine(members: TodayChoreMember[]): TodayNowLine | null {
  const left = members.map((m) => ({ m, left: m.total - m.done })).filter((x) => x.left > 0).sort((a, b) => b.left - a.left)[0];
  if (!left) return null;
  const { m } = left;
  return {
    tone: 'family', icon: m.balance !== null ? '⭐' : '✅', href: '/chores',
    text: `${m.name} has ${left.left} chore${left.left === 1 ? '' : 's'} left (${m.done} of ${m.total})`,
  };
}

function memoryLine(m: TodayMemory | null): TodayNowLine | null {
  if (!m || m.fallback || !m.photo.caption) return null;
  return { tone: 'rain', icon: '📸', href: '/photos', text: `On this day: ${m.photo.caption}${m.year ? `, ${m.year}` : ''}` };
}

/** A big temperature swing across the rest of today, as a jacket reminder. */
function weatherSwing(w: TodayWeather | null): { title: string; sub: string; icon: string } | null {
  if (!w) return null;
  const temps: number[] = [w.current.temp_c, ...w.day_hours.map((h: WeatherHour) => h.temp_c)];
  const hi = Math.max(...temps);
  const lo = Math.min(...temps);
  if (hi - lo < SWING_C) return null;
  const falling = temps.lastIndexOf(lo) > temps.indexOf(hi);
  return falling
    ? { title: `Cooling down to ${Math.round(lo)}° tonight`, sub: 'Take a jacket.', icon: '🧥' }
    : { title: `Warming up to ${Math.round(hi)}° today`, sub: 'Dress in layers.', icon: '🌤️' };
}
