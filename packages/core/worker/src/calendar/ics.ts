import { RRule } from 'rrule';
import { toBase64Url } from '../lib/crypto.ts';
import { addDays, dayOf, isDay, toIsoWithOffset, wallTime, zonedToInstant } from '../lib/time.ts';
import type { SeriesRow } from './series.ts';

/**
 * Reads an iCalendar (RFC 5545) feed into the rows the built-in calendar stores (calendar/series.ts): one row per event,
 * a master for each repeat (its RRULE and the days taken out of it), and an override row for each RECURRENCE-ID. A
 * hand-written reader for what calendar apps send: folded lines, escaped text, TZID and Windows zone names, DATE and
 * DATE-TIME values, DURATION, EXDATE, STATUS:CANCELLED. A malformed event is skipped; the rest of the feed still reads.
 *
 * Known limits: repeats are expanded in the household's zone (a feed in another zone can drift an hour in the weeks the two
 * zones' clocks disagree); a TZID the reader does not know is read in the household's zone.
 */

/** Events read from one feed; the rest are left out and the feed is marked truncated. */
export const MAX_FEED_EVENTS = 5000;

const REPEATS = new Set([RRule.YEARLY, RRule.MONTHLY, RRule.WEEKLY, RRule.DAILY]);

/** Windows zone names (Outlook and Exchange write these) to IANA. Common zones only; others read in the household's zone. */
const WINDOWS_ZONES: Record<string, string> = {
  UTC: 'UTC',
  'Dateline Standard Time': 'Etc/GMT+12',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Alaskan Standard Time': 'America/Anchorage',
  'Pacific Standard Time': 'America/Los_Angeles',
  'US Mountain Standard Time': 'America/Phoenix',
  'Mountain Standard Time': 'America/Denver',
  'Central Standard Time': 'America/Chicago',
  'Eastern Standard Time': 'America/New_York',
  'US Eastern Standard Time': 'America/Indianapolis',
  'Atlantic Standard Time': 'America/Halifax',
  'Newfoundland Standard Time': 'America/St_Johns',
  'SA Pacific Standard Time': 'America/Bogota',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Romance Standard Time': 'Europe/Paris',
  'Central European Standard Time': 'Europe/Warsaw',
  'W. Central Africa Standard Time': 'Africa/Lagos',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kyiv',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Arab Standard Time': 'Asia/Riyadh',
  'Russian Standard Time': 'Europe/Moscow',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'E. Australia Standard Time': 'Australia/Brisbane',
  'Cen. Australia Standard Time': 'Australia/Adelaide',
  'W. Australia Standard Time': 'Australia/Perth',
  'New Zealand Standard Time': 'Pacific/Auckland',
};

const isZone = (z: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

/**
 * The IANA zone of a TZID: the name itself, a Windows name mapped, or the last one or two segments of a path-style name
 * ('/mozilla.org/20050126_1/Europe/Berlin'). The household's zone when none of those is a zone.
 */
export function zoneOf(tzid: string | undefined, household: string): string {
  if (!tzid) return household;
  const name = tzid.trim();
  const candidates = [WINDOWS_ZONES[name], name];
  const parts = name.split('/').filter(Boolean);
  if (parts.length > 1) candidates.push(parts.slice(-2).join('/'), parts[parts.length - 1]!);
  for (const c of candidates) if (c && isZone(c)) return c;
  return household;
}

/** One content line's name, parameters (upper-cased names, unquoted values) and value. */
export interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Splits lines on CRLF, LF or CR, and joins a line that starts with a space or tab onto the one before (RFC 5545 3.1). */
export function unfold(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && out.length) out[out.length - 1] += raw.slice(1);
    else if (raw.length) out.push(raw);
  }
  return out;
}

/** NAME;PARAM=VALUE:VALUE. The value starts at the first colon outside a quoted parameter value. */
export function parseProp(line: string): Prop | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const [name, ...params] = line.slice(0, colon).split(';');
  const out: Record<string, string> = {};
  for (const p of params) {
    const eq = p.indexOf('=');
    if (eq > 0) out[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name!.toUpperCase(), params: out, value: line.slice(colon + 1) };
}

/** Text values: \n, \, \; and \\ (RFC 5545 3.3.11). */
export const unescapeText = (s: string): string => s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

const DATE_TIME = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/;

/** A 'YYYY-MM-DD' that exists in the calendar (no 30 February). */
function realDay(day: string): boolean {
  if (!isDay(day)) return false;
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** A DATE or DATE-TIME value: the day, and the instant for a timed one (null for a date). */
export function parseWhen(value: string, params: Record<string, string>, household: string): { day: string; instant: number | null } | null {
  const m = DATE_TIME.exec(value.trim());
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (!realDay(day)) return null;
  if (!m[4]) return { day, instant: null };
  const [hh, mi, ss] = [Number(m[4]), Number(m[5]), m[6] ? Number(m[6]) : 0];
  if (hh > 23 || mi > 59 || ss > 60) return null;
  const instant = m[7]
    ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hh, mi, ss)
    : zonedToInstant(day, hh, mi, zoneOf(params.TZID, household), ss);
  return { day, instant };
}

const DURATION = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** A DURATION value in milliseconds, or null. */
export function durationMs(s: string): number | null {
  const m = DURATION.exec(s.trim());
  if (!m) return null;
  const n = (x: string | undefined) => (x ? Number(x) : 0);
  const ms = n(m[2]) * 7 * 86_400_000 + n(m[3]) * 86_400_000 + n(m[4]) * 3_600_000 + n(m[5]) * 60_000 + n(m[6]) * 1000;
  return m[1] === '-' ? -ms : ms;
}

/**
 * The RRULE body for the household's zone: UNTIL moved to the house wall clock (the rule's domain), FREQ must be one we
 * expand (YEARLY, MONTHLY, WEEKLY, DAILY). Null for a rule we cannot read or that repeats too often to expand.
 */
export function ruleBodyOf(value: string, household: string): string | null {
  let opts: ReturnType<typeof RRule.parseString>;
  try {
    opts = RRule.parseString(value.replace(/^RRULE:/i, ''));
  } catch {
    return null;
  }
  if (opts.freq === undefined || !REPEATS.has(opts.freq)) return null;
  const until = /UNTIL=([^;]+)/i.exec(value)?.[1];
  if (until) {
    const w = parseWhen(until, {}, household);
    if (!w) return null;
    if (w.instant === null) {
      // a date means the end of that day
      const [y, mo, d] = w.day.split('-').map(Number) as [number, number, number];
      opts.until = new Date(Date.UTC(y, mo - 1, d, 23, 59, 59));
    } else {
      const x = wallTime(w.instant, household);
      opts.until = new Date(Date.UTC(x.y, x.mo - 1, x.d, x.h, x.mi, x.s));
    }
  }
  return RRule.optionsToString(opts).replace(/^RRULE:/, '');
}

/** A stable id for a feed event's UID: 'f' and 16 bytes of SHA-256 (base64url), so it is safe in a client id. */
async function idOf(uid: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(uid)));
  return `f${toBase64Url(digest.slice(0, 16))}`;
}

type Row = Omit<SeriesRow, 'calendar_id'>;

interface Parsed {
  uid: string;
  /** an override's day (the occurrence it replaces); null for a master or a single event */
  recurrenceDay: string | null;
  cancelled: boolean;
  row: Row;
}

/** One VEVENT as a row, or null when it cannot be read. */
function toParsed(props: Prop[], household: string): Parsed | null {
  const get = (name: string) => props.find((p) => p.name === name);
  const uid = get('UID')?.value.trim();
  const startProp = get('DTSTART');
  if (!uid || !startProp) return null;
  const start = parseWhen(startProp.value, startProp.params, household);
  if (!start) return null;
  const allDay = start.instant === null;
  const startIso = allDay ? start.day : toIsoWithOffset(start.instant!, household);

  let endIso: string;
  const endProp = get('DTEND');
  const durProp = get('DURATION');
  if (allDay) {
    let end = endProp ? parseWhen(endProp.value, endProp.params, household)?.day : undefined;
    if (!end && durProp) {
      const d = durationMs(durProp.value);
      if (d !== null) end = addDays(start.day, Math.max(1, Math.round(d / 86_400_000)));
    }
    if (!end || end <= start.day) end = addDays(start.day, 1);
    endIso = end;
  } else {
    let endInstant = endProp ? parseWhen(endProp.value, endProp.params, household)?.instant ?? null : null;
    if (endInstant === null && durProp) {
      const d = durationMs(durProp.value);
      if (d !== null) endInstant = start.instant! + d;
    }
    if (endInstant === null || endInstant < start.instant!) endInstant = start.instant!;
    endIso = toIsoWithOffset(endInstant, household);
  }

  const rruleProp = get('RRULE');
  let rrule: string | null = null;
  if (rruleProp) {
    rrule = ruleBodyOf(rruleProp.value, household);
    if (rrule === null) return null;
  }

  const exdates = props
    .filter((p) => p.name === 'EXDATE')
    .flatMap((p) => p.value.split(',').map((v) => parseWhen(v, p.params, household)))
    .flatMap((w) => (w ? [w.instant === null ? w.day : dayOf(w.instant, household)] : []));

  const rid = get('RECURRENCE-ID');
  let recurrenceDay: string | null = null;
  if (rid) {
    // a "this and following" recurrence override needs the series split this reader does not do
    if (rid.params.RANGE?.toUpperCase() === 'THISANDFUTURE') return null;
    const w = parseWhen(rid.value, rid.params, household);
    if (!w) return null;
    recurrenceDay = w.instant === null ? w.day : dayOf(w.instant, household);
  }

  const title = unescapeText(get('SUMMARY')?.value ?? '').trim().slice(0, 200) || '(No title)';
  const location = unescapeText(get('LOCATION')?.value ?? '').trim().slice(0, 200) || null;
  const notes = unescapeText(get('DESCRIPTION')?.value ?? '').trim().slice(0, 2000) || null;
  return {
    uid,
    recurrenceDay,
    cancelled: get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED',
    row: {
      id: '',
      title,
      start: startIso,
      end: endIso,
      all_day: allDay,
      member_ids: [],
      location,
      notes,
      rrule,
      exdates: [...new Set(exdates)].sort(),
      series_id: null,
      original_date: null,
      created_by: null,
      color_id: null,
      meal_key: null,
    },
  };
}

export interface ParsedFeed {
  /** the rows to store: events, masters with their exdates, and overrides (id `<series>@<day>`) */
  rows: Row[];
  /** more than MAX_FEED_EVENTS events: the first ones are kept */
  truncated: boolean;
  /** events left out because they could not be read */
  skipped: number;
}

/** A feed as rows, or null when the text is not an iCalendar at all. Never throws on malformed content. */
export async function parseFeed(text: string, household: string): Promise<ParsedFeed | null> {
  const events: Prop[][] = [];
  let current: Prop[] | null = null;
  let inAlarm = false;
  let calendar = false;
  for (const line of unfold(text)) {
    const p = parseProp(line);
    if (!p) continue;
    const kind = p.value.trim().toUpperCase();
    if (p.name === 'BEGIN') {
      if (kind === 'VCALENDAR') calendar = true;
      if (kind === 'VEVENT') current = [];
      if (kind === 'VALARM') inAlarm = true;
      continue;
    }
    if (p.name === 'END') {
      if (kind === 'VALARM') inAlarm = false;
      if (kind === 'VEVENT' && current) {
        events.push(current);
        current = null;
      }
      continue;
    }
    // an alarm's own properties are not the event's (its DESCRIPTION is not the event's)
    if (current && !inAlarm) current.push(p);
  }
  if (!calendar) return null;

  const truncated = events.length > MAX_FEED_EVENTS;
  const parsed: Parsed[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const props of events.slice(0, MAX_FEED_EVENTS)) {
    let p: Parsed | null = null;
    try {
      p = toParsed(props, household);
    } catch {
      p = null;
    }
    if (!p) {
      skipped++;
      continue;
    }
    const key = `${p.uid}|${p.recurrenceDay ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    parsed.push(p);
  }

  // a cancelled master removes its series; a cancelled override removes its occurrence
  const cancelledSeries = new Set(parsed.filter((p) => !p.recurrenceDay && p.cancelled).map((p) => p.uid));
  const cancelledDays = new Map<string, string[]>();
  for (const p of parsed) {
    if (p.recurrenceDay && p.cancelled) cancelledDays.set(p.uid, [...(cancelledDays.get(p.uid) ?? []), p.recurrenceDay]);
  }

  const rows: Row[] = [];
  const masterOf = new Map<string, Row>();
  for (const p of parsed) {
    if (p.recurrenceDay || p.cancelled || cancelledSeries.has(p.uid)) continue;
    const row = { ...p.row, id: await idOf(p.uid) };
    rows.push(row);
    masterOf.set(p.uid, row);
  }
  for (const [uid, days] of cancelledDays) {
    const master = masterOf.get(uid);
    if (master) master.exdates = [...new Set([...master.exdates, ...days])].sort();
  }
  for (const p of parsed) {
    if (!p.recurrenceDay || p.cancelled || cancelledSeries.has(p.uid)) continue;
    const seriesId = masterOf.get(p.uid)?.id ?? null;
    const id = await idOf(p.uid);
    // with no series in the feed, the override is shown as the event it is (its id keeps the day)
    rows.push({
      ...p.row,
      id: `${id}@${p.recurrenceDay}`,
      series_id: seriesId ? id : null,
      original_date: seriesId ? p.recurrenceDay : null,
    });
  }
  return { rows, truncated, skipped };
}
