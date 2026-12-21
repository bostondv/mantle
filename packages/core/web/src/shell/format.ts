import { now, timezone } from '../clock.ts';

/** "Monday, October 12" in the household zone. */
export function longDate(ts: number = now()): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, weekday: 'long', month: 'long', day: 'numeric' }).format(ts);
}

/** { time: '3:20', period: 'PM' } for the top bar clock. */
export function clockParts(ts: number = now()): { time: string; period: string } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(ts);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { time: `${get('hour')}:${get('minute')}`, period: get('dayPeriod') };
}

/** "just now", "3 min ago", "1 hr ago", "Oct 9" (relative to the app clock). */
export function ago(ts: number): string {
  const mins = Math.round((now() - ts) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} hr ago`;
  return shortDate(ts);
}

/** "Oct 9" in the household zone. */
export function shortDate(ts: number): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, month: 'short', day: 'numeric' }).format(ts);
}

/** "Mar 2027" in the household zone. */
export function monthYear(ts: number): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, month: 'short', year: 'numeric' }).format(ts);
}
