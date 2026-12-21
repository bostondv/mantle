// The app's "now". The server clock is fixed in local dev (Mon 2026-10-12 15:20), so the client derives an
// offset from /api/clock and uses now() everywhere instead of Date.now() or new Date().
import { signal } from '@preact/signals';
import type { ClockInfo } from '@fd/shared';

let offset = 0;
export const timezone = signal('America/Toronto');
export const clockFixed = signal(false);
/** Ticks every 30 s; read it inside a component to re-render with the time. */
export const tick = signal(0);

export function initClock(info: ClockInfo) {
  offset = info.now - Date.now();
  timezone.value = info.timezone;
  clockFixed.value = info.fixed;
}

/** epoch ms, server-adjusted */
export const now = () => Date.now() + offset;

/** 'YYYY-MM-DD' of `ts` in the household time zone. */
export function dayOf(ts: number = now()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone.value, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);
}
export const today = () => dayOf();

setInterval(() => {
  tick.value++;
}, 30_000);
