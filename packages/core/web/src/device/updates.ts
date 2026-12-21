// After a deploy, an always-on frame (or an app left open on a phone) keeps running the old build. This compares the
// running build's entry script with the one the server's page names now (every 5 minutes, and when the app comes back to
// the foreground) and, once they differ, reloads at a quiet moment:
//   frame   while an idle stage is on (screensaver, dim or off), never in cook mode
//   others  when the app comes back to the foreground, with no sheet open and nothing being typed
// In dev the entry is /src/main.tsx, not a hashed asset, so this never fires there.
import { effect } from '@preact/signals';
import { isFrame } from '../layout.ts';
import { current } from '../router.ts';
import { idleAny } from './settings.ts';

const CHECK_MS = 5 * 60_000;
const ENTRY = /\/assets\/index-[\w-]+\.js/;

let started = false;
let stale = false;

const runningEntry = (): string | null => {
  for (const s of Array.from(document.scripts)) {
    const m = s.src ? ENTRY.exec(new URL(s.src, location.href).pathname) : null;
    if (m) return m[0];
  }
  return null;
};

async function check(): Promise<void> {
  const mine = runningEntry();
  if (stale || !mine || !navigator.onLine) return;
  try {
    const res = await fetch(`/?build-check=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'text/html' } });
    if (!res.ok || res.redirected) return;
    const live = ENTRY.exec(await res.text())?.[0];
    if (live && live !== mine) {
      stale = true;
      reloadIfQuiet();
    }
  } catch {
    /* offline or the server is busy: the next check tries again */
  }
}

function busy(): boolean {
  const el = document.activeElement;
  const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
  return typing || document.querySelector('dialog[open]') !== null;
}

function reloadIfQuiet(): void {
  if (!stale) return;
  const quiet = isFrame() ? idleAny.peek() && !/\/cook$/.test(current.peek().path) : document.visibilityState === 'visible' && !busy();
  if (quiet) location.reload();
}

/** Starts the build checks once (App.tsx, after boot). */
export function startUpdateChecks(): void {
  if (started || !runningEntry()) return;
  started = true;
  setInterval(() => void check(), CHECK_MS);
  // a frame reloads as soon as it goes idle with a new build waiting
  effect(() => {
    if (idleAny.value) reloadIfQuiet();
  });
  // a phone or laptop: back in the foreground (also how a frame that slept wakes up) checks at once
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (stale && !isFrame()) reloadIfQuiet();
    else void check().then(() => !isFrame() && reloadIfQuiet());
  });
  window.addEventListener('framewake', () => void check());
}
