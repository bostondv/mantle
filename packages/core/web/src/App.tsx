// App root: route loading (lazy screens), the shell (rail / tab bar / top bar), sheets and toasts.
import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import { useEffect } from 'preact/hooks';
import { Button, EmptyState, Skeleton, ToastHost } from '@fd/ui';
import { api } from './api.ts';
import { loadBoot } from './boot.ts';
import { booted, bootError } from './layout.ts';
import { current, match, type Route } from './router.ts';
import { DeviceEffects } from './device/DeviceEffects.tsx';
import { startUpdateChecks } from './device/updates.ts';
import { Shell } from './shell/Shell.tsx';
import styles from './shell/shell.module.css';
import './screens/today/layout.css';

type Loader = Route['load'];
// Loaded screen components by loader, so revisiting a route (or moving between routes sharing a module) renders at once.
const loaded = new Map<Loader, ComponentType>();
const failed = signal<Loader | null>(null);
// Imports in flight. Started while rendering, not in the effect: effects wait for the frame that swaps the screen to its skeleton
// (~50 ms of the wall frame's CPU) before the chunk is even asked for.
const requested = new Map<Loader, ReturnType<Loader>>();
function request(l: Loader) {
  let p = requested.get(l);
  if (!p) {
    p = l();
    requested.set(l, p);
    p.then(undefined, () => requested.delete(l));
  }
  return p;
}
const version = signal(0);

// An import rejected because the page is being left (a navigation in flight) is not a stale chunk.
let leaving = false;
window.addEventListener('beforeunload', () => (leaving = true));
window.addEventListener('pagehide', () => (leaving = true));

let reloading = false;
// The preload event and the import's own rejection report the same failure within a moment: one decision for both,
// or the second call would see the first's flag and reload again, forever.
let decision: { at: number; result: boolean } | null = null;
function reloadOnce(): boolean {
  if (decision && Date.now() - decision.at < 2000) return decision.result;
  const result = decide();
  decision = { at: Date.now(), result };
  return result;
}
function decide(): boolean {
  if (leaving || reloading) return true;
  // Offline, a reload cannot fetch the new build: say so (Reload / Try again) instead.
  if (!navigator.onLine) return false;
  const key = `chunk-reload:${location.pathname}`;
  try {
    if (sessionStorage.getItem(key)) {
      sessionStorage.removeItem(key);
      return false;
    }
    sessionStorage.setItem(key, '1');
  } catch {
    return false;
  }
  reloading = true;
  location.reload();
  return true;
}

// Vite's preload helper (a lazy screen or sheet whose file is gone after a deploy) reports here before the import itself
// rejects. Same single automatic reload per path as a failed screen import; the import's own rejection is still handled below.
window.addEventListener('vite:preloadError', () => {
  setTimeout(() => void serverUp().then((up) => up && reloadOnce()), 300);
});

// A chunk that will not load while the server cannot be reached is the connection, not a stale build: a reload cannot help.
// `navigator.onLine` is true for a lot of dead connections, so ask the server; the fetch wrapper marks us offline when it fails
// (which shows the offline pill).
async function serverUp(): Promise<boolean> {
  if (leaving || reloading) return true;
  try {
    await api.getData('/api/clock');
    return true;
  } catch {
    return false;
  }
}

function Loading() {
  return (
    <div class={styles.loading} aria-busy="true">
      <Skeleton width="40%" height={28} />
      <Skeleton height={120} radius={20} />
      <Skeleton height={120} radius={20} />
    </div>
  );
}

function NotFound() {
  return (
    <EmptyState class={styles.nf} icon="search" title="Page not found" action={<Button variant="primary" href="/">Back to Today</Button>}>
      That page doesn’t exist, or it moved.
    </EmptyState>
  );
}

export function App() {
  const m = current.value;
  void version.value;
  // A sheet route (`under`) renders the page behind it plus the sheet on top; the page keeps its component instance.
  const under = m.route?.under ? match(m.route.under(m.params)).route : null;
  const load = (under ?? m.route)?.load;
  const overLoad = under ? m.route?.load : undefined;
  for (const l of [load, overLoad]) if (l && !loaded.has(l) && failed.peek() !== l) void request(l);
  useEffect(() => {
    for (const l of [load, overLoad]) {
      if (!l || loaded.has(l)) continue;
      failed.value = null;
      request(l).then(
        (mod) => {
          // cleared once the screen has stood a while: a part of it that loads after it (a Settings page) shares the one reload
          const key = `chunk-reload:${location.pathname}`;
          setTimeout(() => {
            try {
              if (!reloading) sessionStorage.removeItem(key);
            } catch {}
          }, 10_000);
          loaded.set(l, mod.default);
          version.value++;
        },
        () => {
          // A chunk that 404s or fails mid-deploy (old index, new hashed chunks): reload once to the target URL to pick up
          // the new build. sessionStorage guards against a reload loop; the second failure shows the retry screen.
          // Wait a beat: a rejection caused by leaving the page arrives just before the unload events.
          setTimeout(() => {
            void serverUp().then((up) => {
              if (!up || !reloadOnce()) failed.value = l;
            });
          }, 300);
        },
      );
    }
  }, [load, overLoad]);

  // The screen's chunk is loading from the first frame, but nothing renders from it until who we are and the clock are known.
  const ready = booted.value;
  // once signed in: watch for a newer build (a frame left on reloads itself when idle; device/updates.ts)
  useEffect(() => {
    if (ready) startUpdateChecks();
  }, [ready]);
  const C = ready && load ? loaded.get(load) : undefined;
  const Over = ready && overLoad ? loaded.get(overLoad) : undefined;
  if (bootError.value && !ready) {
    return (
      <Shell>
        <EmptyState icon="wifi" title="Couldn’t reach the server" action={<Button variant="primary" onClick={() => void loadBoot()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      </Shell>
    );
  }
  return (
    <>
      <Shell>
        {!m.route ? (
          <NotFound />
        ) : C ? (
          <>
            <C />
            {Over ? <Over /> : null}
          </>
        ) : failed.value === load ? (
          <EmptyState icon="wifi" title="Couldn’t load this screen" action={<Button variant="primary" onClick={() => location.reload()}>Reload</Button>}>
            Check your connection and try again.
          </EmptyState>
        ) : (
          <Loading />
        )}
      </Shell>
      <ToastHost />
      {ready ? <DeviceEffects /> : null}
    </>
  );
}
