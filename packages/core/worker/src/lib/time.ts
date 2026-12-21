// Time zone helpers (Workers have Intl). Conventions: instants are epoch ms; calendar days are 'YYYY-MM-DD'
// in the household time zone; timed event strings are ISO 8601 with offset.

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export interface Wall { y: number; mo: number; d: number; h: number; mi: number; s: number }

export function wallTime(ts: number, tz: string): Wall {
  const p: Record<string, number> = {};
  for (const part of fmt(tz).formatToParts(new Date(ts))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** Offset of `tz` from UTC at instant `ts`, in minutes (EDT = -240). */
export function offsetMinutes(ts: number, tz: string): number {
  const w = wallTime(ts, tz);
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ts / 1000) * 1000) / 60000);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** 'YYYY-MM-DD' of an instant in the zone. */
export function dayOf(ts: number, tz: string): string {
  const w = wallTime(ts, tz);
  return `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)}`;
}

/** Instant of a wall-clock time in the zone (handles DST by re-checking the offset). */
export function zonedToInstant(day: string, hh: number, mm: number, tz: string, ss = 0): number {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, mo - 1, d, hh, mm, ss);
  let ts = guess - offsetMinutes(guess, tz) * 60000;
  ts = guess - offsetMinutes(ts, tz) * 60000;
  return ts;
}

export function startOfDay(day: string, tz: string): number {
  return zonedToInstant(day, 0, 0, tz);
}

/** ISO 8601 with numeric offset, e.g. 2026-10-12T15:20:00-04:00 */
export function toIsoWithOffset(ts: number, tz: string): string {
  const w = wallTime(ts, tz);
  const off = offsetMinutes(ts, tz);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}:${pad(w.s)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

export function addDays(day: string, n: number): string {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Monday of the week containing `day`. */
export function weekStart(day: string): string {
  const [y, mo, d] = day.split('-').map(Number) as [number, number, number];
  const dow = (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7; // Mon=0
  return addDays(day, -dow);
}

export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
