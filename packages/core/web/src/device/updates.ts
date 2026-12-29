// After a deploy, an always-on frame (or an app left open on a phone) keeps running the old build. This compares the
// running build's entry script with the one the server's page names now (every 5 minutes, and when the app comes back to
// the foreground) and, once they differ, reloads at a quiet moment:
//   frame   after FRAME_QUIET_MS without a touch, pointer, key or scroll (at once while an idle stage is on: screensaver,
//           dim or off), whatever the idle timers are set to. Never in cook mode, with a sheet or dialog open, while
//           something is being typed, offline or with a write out; a blocked reload is tried again every second. A build a
//           reload did not bring (the service worker served the old shell) waits SAME_BUILD_WAIT_MS before another try.
//   others  when the app comes back to the foreground, with no sheet open and nothing being typed
// In dev the entry is /src/main.tsx, not a hashed asset, so this never fires there.
import { effect } from '@preact/signals';
import { isFrame } from '../layout.ts';
import { online, writePending } from '../net.ts';
import { current } from '../router.ts';
import { idleAny } from './settings.ts';

const CHECK_MS = 5 * 60_000;
/** A frame reloads a stale build once nobody has touched it for this long. */
export const FRAME_QUIET_MS = 60_000;
/** How often a frame with a new build waiting looks for a quiet moment. */
const RETRY_MS = 1_000;
const SAME_BUILD_WAIT_MS = 60 * 60_000;
/** sessionStorage: the build the last reload was for, and when. */
const TRIED_KEY = 'fd:reload-build';
const ENTRY = /\/assets\/index-[\w-]+\.js/;
const INPUT = ['pointerdown', 'pointermove', 'pointerup', 'touchstart', 'touchmove', 'keydown', 'input', 'wheel', 'scroll', 'framewake'];

let started = false;
/** The entry the server names, once it differs from the running one. */
let stale: string | null = null;
let lastInput = 0;

const runningEntry = (): string | null => {
  for (const s of Array.from(document.scripts)) {
    const m = s.src ? ENTRY.exec(new URL(s.src, location.href).pathname) : null;
    if (m) return m[0];
  }
  return null;
};

async function check(): Promise<void> {
  const mine = runningEntry();
  // a frame keeps looking while stale: a newer deploy is a different build to reload for
  if ((stale && !isFrame()) || !mine || !navigator.onLine) return;
  try {
    const res = await fetch(`/?build-check=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'text/html' } });
    if (!res.ok || res.redirected) return;
    const live = ENTRY.exec(await res.text())?.[0];
    if (live) {
      stale = live !== mine ? live : null;
      reloadIfQuiet();
    }
  } catch {
    /* offline or the server is busy: the next check tries again */
  }
}

function busy(dialogs: string): boolean {
  const el = document.activeElement;
  const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
  return typing || document.querySelector(dialogs) !== null;
}

/** False when a reload for this build was tried lately, or that cannot be remembered (then a loop could not be stopped). */
function claimReload(build: string): boolean {
  try {
    const [tried, at] = (sessionStorage.getItem(TRIED_KEY) ?? '').split(' ');
    if (tried === build && Date.now() - Number(at) < SAME_BUILD_WAIT_MS) return false;
    sessionStorage.setItem(TRIED_KEY, `${build} ${Date.now()}`);
    return true;
  } catch {
    return false;
  }
}

function reloadIfQuiet(): void {
  if (!stale) return;
  if (!isFrame()) {
    if (document.visibilityState === 'visible' && !busy('dialog[open]')) location.reload();
    return;
  }
  if (!idleAny.peek() && Date.now() - lastInput < FRAME_QUIET_MS) return;
  if (!navigator.onLine || !online.peek() || writePending() || /\/cook$/.test(current.peek().path)) return;
  // the photo viewer and the popovers are not <dialog> elements
  if (busy('dialog[open], [role="dialog"]:not(dialog)')) return;
  if (claimReload(stale)) location.reload();
}

/** Starts the build checks once (App.tsx, after boot). Returns a stop function (tests). */
export function startUpdateChecks(): (() => void) | undefined {
  if (started || !runningEntry()) return;
  started = true;
  lastInput = Date.now();
  const listening = new AbortController();
  const { signal } = listening;
  const timers = [setInterval(() => void check(), CHECK_MS)];
  if (isFrame()) {
    const bump = () => {
      lastInput = Date.now();
    };
    for (const e of INPUT) window.addEventListener(e, bump, { capture: true, passive: true, signal });
    timers.push(setInterval(reloadIfQuiet, RETRY_MS));
  }
  // a frame reloads as soon as it goes idle with a new build waiting
  const stopIdle = effect(() => {
    if (idleAny.value) reloadIfQuiet();
  });
  // a phone or laptop: back in the foreground (also how a frame that slept wakes up) checks at once
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState !== 'visible') return;
      if (stale && !isFrame()) reloadIfQuiet();
      else void check().then(() => !isFrame() && reloadIfQuiet());
    },
    { signal },
  );
  window.addEventListener('framewake', () => void check(), { signal });
  return () => {
    listening.abort();
    timers.forEach(clearInterval);
    stopIdle();
    started = false;
    stale = null;
  };
}
