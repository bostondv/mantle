// This device's settings (GET/PATCH /api/devices/me/settings): the frame's screensaver timing, sleep schedule and brightness,
// and the device name. Kept by the Worker per session, so a reload gets the same values back. DeviceEffects
// (device/DeviceEffects.tsx) applies them on every screen; the Settings screen edits them.
import { computed, signal } from '@preact/signals';
import type { DeviceSettings, PatchDeviceSettingsRequest } from '@fd/shared';
import { api } from '../api.ts';
import { now, tick, timezone } from '../clock.ts';

const PATH = '/api/devices/me/settings';

/** null until the first load. */
export const deviceSettings = signal<DeviceSettings | null>(null);

/** Loads this session's settings into `deviceSettings`. Throws when the Worker does not answer. */
export async function loadDeviceSettings(): Promise<DeviceSettings> {
  const value = await api.getData<DeviceSettings>(PATH);
  deviceSettings.value = value;
  return value;
}

/**
 * Saves a change. The signal takes it at once (the screen and the effects follow), and a refusal puts the previous
 * values back and throws, so the caller can say so.
 */
export async function saveDeviceSettings(patch: PatchDeviceSettingsRequest): Promise<void> {
  const before = deviceSettings.value;
  if (before) deviceSettings.value = { ...before, ...patch };
  try {
    deviceSettings.value = await api.patch<DeviceSettings>(PATH, patch);
  } catch (err) {
    deviceSettings.value = before;
    throw err;
  }
}

/** 'HH:MM' as minutes after midnight. */
export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

/** Minutes after midnight of `ts` in the household's zone. */
export function minuteOfDay(ts: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ts);
  const h = Number(parts.find((p) => p.type === 'hour')?.value);
  const m = Number(parts.find((p) => p.type === 'minute')?.value);
  return h * 60 + m;
}

/** Whether a minute of the day is inside [from, to). A window that starts later than it ends crosses midnight (22:00-06:30). */
export function inSleepWindow(minute: number, from: string, to: string): boolean {
  const a = minutesOf(from);
  const b = minutesOf(to);
  return a < b ? minute >= a && minute < b : minute >= a || minute < b;
}

/** Whether the schedule has the screen asleep at `ts`. */
export function asleepAt(ts: number, settings: DeviceSettings | null, zone: string): boolean {
  if (!settings || settings.sleep_from === null || settings.sleep_to === null) return false;
  return inSleepWindow(minuteOfDay(ts, zone), settings.sleep_from, settings.sleep_to);
}

/** The next epoch ms after `ts` at which the household clock reads `hhmm` (when the sleep schedule ends). */
export function nextClockTime(ts: number, hhmm: string, zone: string): number {
  const target = minutesOf(hhmm);
  const start = ts - (ts % 60_000) + 60_000;
  for (let t = start; t < start + 26 * 3_600_000; t += 60_000) if (minuteOfDay(t, zone) === target) return t;
  return start + 24 * 3_600_000;
}

/** Epoch ms until which a tap has the sleeping screen awake (set and cleared by DeviceEffects). 0 when not woken. */
export const awakeUntil = signal(0);

/**
 * What the idle timers have done since the last touch (DeviceEffects): the screen is dimmed, the screensaver is up, the
 * screen is off. Each flag turns on once its timeout has passed and all clear on the next touch.
 */
export const idle = signal({ dim: false, saver: false, off: false });
export const idleAny = computed(() => idle.value.dim || idle.value.saver || idle.value.off);

/** True while the sleep schedule says the screen should be dark, and no tap has woken it. Re-evaluated every 30 s (the clock tick) and when a tap wakes it. */
export const scheduleAsleep = computed(() => {
  void tick.value;
  if (awakeUntil.value > Date.now()) return false;
  return asleepAt(now(), deviceSettings.value, timezone.value);
});

/** True while the screen is dark, from the sleep schedule or the idle "off" stage. data.ts stops polling while this is true and refreshes at once when it clears. */
export const asleep = computed(() => scheduleAsleep.value || idle.value.off);
