import { defineConfig } from '@playwright/test';
import { BASE, PORT } from './env.ts';
import { chrome113 } from '../scripts/chrome113.ts';
import { layout } from '../scripts/lib/layout.ts';
import { assertLocalBuild } from '../scripts/local-build.ts';
import { DEVICES } from './devices.ts';

// The wall frame runs Android WebView 113. The wide projects launch Chrome for Testing 113.0.5672.63 (npm run chrome113 fetches it;
// `npm run e2e` does that first). If it is missing they run on Playwright's bundled Chromium and say so: nothing falls back silently.
const c113 = chrome113();
if (!c113.path) console.warn(`\n[e2e] Chrome ${c113.version} is not installed: the tablet project uses the bundled Chromium, NOT the frame's engine. Run: npm run chrome113\n`);

// E2E_TARGET=prod is the final gate (npm run verify): it serves the LOCAL PRODUCTION BUILD in the entry's dist, apps/cloud/dist (vite preview, the
// bundle users get) instead of the dev server. The build is made once by verify (build-local); this config never builds.
// Default (dev): the Vite dev server, for day-to-day runs (--feature, --changed).
const prod = process.env.E2E_TARGET === 'prod';
if (prod) assertLocalBuild();
// The gate shares its machine with other work, so it waits longer and retries a failed test once (reported as flaky, not hidden).
if (prod) process.env.FEATUREMAP_TIMEOUT_MS ??= '20000';

// Both projects run against one local DB in single-server mode, so specs keep their own data (unique titles, a kid and meal weeks per
// project, relative assertions). Setting fullyParallel: true lets --shard split tests evenly across files while workers: 1 keeps each server sequential.
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  // One worker: under parallel load within one server the Vite dev proxy to workerd intermittently fails ("fetch failed").
  workers: 1,
  // Day to day a flake is a bug to fix: no retries. The gate retries once (see above).
  retries: prod ? 1 : 0,
  timeout: prod ? 90_000 : 60_000,
  expect: { timeout: prod ? 20_000 : 10_000 },
  reporter: 'list',
  // E2E_OUT: a private results folder, so parallel runs (each with its own E2E_PORT and FD_STATE_DIR) don't delete each other's artifacts
  outputDir: process.env.E2E_OUT ?? 'test-results',
  use: { baseURL: BASE, trace: 'retain-on-failure' },
  projects: [
    // the devices are shared with the feature map (devices.ts); tablet runs Chrome 113 (see above)
    { name: 'phone', use: DEVICES.phone },
    // only what phone cannot cover: wide-only tests and one smoke test per area (on the frame's engine)
    { name: 'tablet', use: DEVICES.tablet, grep: /@only:tablet|@smoke/ },
  ],
  webServer: {
    // fresh local DB and the example household (db:reset seeds household.example.json: no real emails), then the dev server
    // (or, prod: vite preview of the built dist) on a dedicated port
    // The npm scripts are the repo root's (where npm runs, which holds .wrangler and node_modules); the suite itself may live in core/.
    command: prod ? `npm run ${layout.script('db:reset')} && PORT=${PORT} npm run ${layout.script('preview')}` : `npm run ${layout.script('db:reset')} && PORT=${PORT} npm run ${layout.script('dev')}`,
    cwd: layout.root,
    // preview must not see CLOUDFLARE_ENV: the built config is already the local env (as quality does)
    ...(prod ? { env: { CLOUDFLARE_ENV: '', FD_NO_INSPECTOR: '1' } } : {}),
    // /api/auth/me answers 401 only once workerd is serving; /signin is static and answers before the Worker is ready
    url: `${BASE}/api/auth/me`,
    // E2E_REUSE=1: run against a dev server already on the port (no DB reset), for quicker local reruns
    reuseExistingServer: process.env.E2E_REUSE === '1',
    timeout: 240_000,
  },
});
