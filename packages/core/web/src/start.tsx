import '@fd/ui/tokens.css';
import '../../../ui/src/components.css';
import './global.css';
import { render } from 'preact';
import { App } from './App.tsx';
import { applySavedDevice, loadBoot } from './boot.ts';
import { registerExtensions, type StartOptions } from './extensions.ts';
import { interceptLinks, reroute, routes } from './router.ts';
import { sheetRegistry } from './sheets.ts';
import { CORE_SECTIONS } from './screens/settings/sections.ts';

export type { SettingsCard, StartOptions } from './extensions.ts';

/**
 * Starts the app in this page. Both entries (apps/self and apps/cloud) call it from their src/main.tsx, so the boot order is the
 * same for both. `options` adds what a product needs on top of the core (routes, sheets, Settings sections, the plan-limit
 * answer); everything in it is checked before anything renders (extensions.ts).
 */
export function startApp(options: StartOptions = {}): void {
  registerExtensions(options, {
    routes: routes.map((r) => r.pattern),
    sheets: Object.keys(sheetRegistry),
    settingsSections: [...CORE_SECTIONS],
  });
  // the address was matched at import, before the product's routes were known
  reroute();
  // Paint the shell and a skeleton now. Who we are and the app clock load in parallel with the first screen's chunk
  // (App starts that import on mount); the screen itself waits for `booted`. The Worker already refuses a signed-out request.
  applySavedDevice();
  interceptLinks();
  render(<App />, document.getElementById('app')!);
  void loadBoot();
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    // Once the worker is active, ask it to keep the app shell for offline starts (a first visit never passes through it).
    void navigator.serviceWorker
      .register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      // let the first screen's files finish loading, so they are in the list
      .then((r) => new Promise<ServiceWorkerRegistration>((done) => setTimeout(() => done(r), 500)))
      .then((r) => {
        const loaded = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /\/(assets|fonts)\/|\/icons\.svg/.test(u));
        r.active?.postMessage({ type: 'ensure-shell', loaded });
      })
      .catch(() => {});
  }
}
