// Is the server reachable? `navigator.onLine` only knows about the device's connection, so a failed request also marks us
// offline and the next answer marks us online again. Read `online` in a component to show the offline banner.
import { signal } from '@preact/signals';

export const online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);

/** Called by the fetch wrapper: a response of any status means the server answered; a thrown fetch means it did not. */
export function reachable(ok: boolean) {
  if (online.peek() !== ok) online.value = ok;
}

window.addEventListener('online', () => (online.value = true));
window.addEventListener('offline', () => (online.value = false));

let writes = 0;
/** True while a write is out (a reload now could lose it). */
export const writePending = () => writes > 0;
/** Counts `run` as a pending write until it settles. */
export async function trackWrite<T>(run: () => Promise<T>): Promise<T> {
  writes++;
  try {
    return await run();
  } finally {
    writes--;
  }
}
/** fetch for a write that cannot go through api.ts (multipart, a DELETE with a body). */
export const writeFetch = (path: string, init: RequestInit): Promise<Response> => trackWrite(() => fetch(path, init));

/** localStorage key of the saved boot answer (boot.ts). Forgotten on sign-out and on a 401. */
export const BOOT_KEY = 'fd:boot';
export function forgetBoot() {
  try {
    localStorage.removeItem(BOOT_KEY);
  } catch {
    /* private mode */
  }
}
