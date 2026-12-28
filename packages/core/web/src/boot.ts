// Boot: who is signed in (GET /api/auth/me) and the app clock (GET /api/clock). Started at once and in parallel with the
// first screen's chunk; screens render when `booted` is set. The last good answer is kept on the device so the installed
// app can open with no connection (the shell comes from the service worker; data does not, and every request still has
// to pass the Worker's gate). Signing out, or a 401, forgets it.
import type { ClockInfo, MeResponse } from '@fd/shared';
import { api, ApiError } from './api.ts';
import { initClock } from './clock.ts';
import { booted, bootError, demo, session, setDevice } from './layout.ts';
import { BOOT_KEY as KEY } from './net.ts';

interface Saved {
  me: MeResponse;
  timezone: string;
}

function readSaved(): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    return s && s.me && typeof s.timezone === 'string' ? s : null;
  } catch {
    return null;
  }
}

/** Before the first paint: a demo starts with its bar, and a device that was a frame last time starts at frame density (the saved boot copy), so the shell does not jump when `me` answers. */
export function applySavedDevice(): void {
  const saved = readSaved();
  setDevice(saved?.me.kind === 'frame');
  // the demo bar is in the first paint, so nothing moves down when `me` answers
  demo.value = saved?.me.demo ?? null;
}

let waitingForNetwork = false;

export async function loadBoot(): Promise<void> {
  bootError.value = false;
  try {
    const [me, clock] = await Promise.all([api.getData<MeResponse>('/api/auth/me'), api.getData<ClockInfo>('/api/clock')]);
    session.value = me;
    demo.value = me.demo ?? null;
    initClock(clock);
    try {
      localStorage.setItem(KEY, JSON.stringify({ me, timezone: clock.timezone } satisfies Saved));
    } catch {
      /* private mode */
    }
    booted.value = true;
  } catch (err) {
    // a 401 is already on its way to /signin
    if (err instanceof ApiError && err.status === 401) return;
    const saved = err instanceof ApiError && err.status === 0 ? readSaved() : null;
    if (!saved) {
      bootError.value = true;
      return;
    }
    // Offline: open as the last signed-in person, on this device's clock. When the connection returns, ask the server again
    // (a 401 sends them to sign in).
    session.value = saved.me;
    demo.value = saved.me.demo ?? null;
    initClock({ now: Date.now(), timezone: saved.timezone, fixed: false });
    booted.value = true;
    if (!waitingForNetwork) {
      waitingForNetwork = true;
      window.addEventListener(
        'online',
        () => {
          waitingForNetwork = false;
          void loadBoot();
        },
        { once: true },
      );
    }
  }
}
