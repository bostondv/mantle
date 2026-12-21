// Day strings ('YYYY-MM-DD' in the household zone) and small formatting helpers for the chores and rewards screens.
import { today } from '../../clock.ts';
import { longDate } from '../../shell/format.ts';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The ?date= the screen was opened with, or today when it is missing or not a day. */
export function dayFrom(value: string | null | undefined): string {
  return value && DAY.test(value) && !Number.isNaN(Date.parse(value)) ? value : today();
}

/** `n` days after (or before) a day. UTC arithmetic, so no daylight-saving surprises. */
export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);

/** "Monday, October 12" */
export const longDay = (day: string) => longDate(noon(day));

/** "Tue" */
export function shortWeekday(day: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(noon(day));
}

/** "16:15" -> "4:15 PM" */
export function time12(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
