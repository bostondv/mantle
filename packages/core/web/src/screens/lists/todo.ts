// To-do list helpers: the due date label and tint, and the "Due date" order. Dates are 'YYYY-MM-DD' in the household zone;
// "today" comes from the app clock (clock.ts), never Date.now().
import type { TaskItem } from '@fd/shared';
import { today } from '../../clock.ts';

export interface DueView {
  label: string;
  /** late = past, today = due today, '' = later */
  tone: 'late' | 'today' | '';
  /** "2 days late" etc. for the detail sheet */
  detail: string;
}

/** Days from `a` to `b` (both 'YYYY-MM-DD'). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86_400_000);
}

/** "Sat, Oct 10", with the year when it isn't this year. */
export function shortDay(due: string, now = today()): string {
  const [y, m, d] = due.split('-').map(Number) as [number, number, number];
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(y === Number(now.slice(0, 4)) ? {} : { year: 'numeric' as const }),
  }).format(Date.UTC(y, m - 1, d));
  return text;
}

export function dueView(due: string, now = today()): DueView {
  const n = daysBetween(now, due);
  const label = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : shortDay(due, now);
  const detail = n < 0 ? `${shortDay(due, now)} · ${-n === 1 ? '1 day' : `${-n} days`} late` : n === 0 ? 'Today' : label;
  return { label, tone: n < 0 ? 'late' : n === 0 ? 'today' : '', detail };
}

/** The order items show in: position, then created_at, then id. The same order the API sends (worker lists/store.ts). */
export const byOrder = (a: TaskItem, b: TaskItem) =>
  a.position - b.position || (a.created_at ?? 0) - (b.created_at ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Open items by due date (none last), ties in the list's own order. */
export const byDue = (a: TaskItem, b: TaskItem) => {
  if (a.due && b.due) return a.due < b.due ? -1 : a.due > b.due ? 1 : byOrder(a, b);
  if (a.due) return -1;
  if (b.due) return 1;
  return byOrder(a, b);
};
