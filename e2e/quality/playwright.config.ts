import { defineConfig, devices } from '@playwright/test';
import { VIEWPORTS } from './budgets.ts';
import { BASE, PORT, TARGET } from './env.ts';
import { chrome113, chrome113Launch } from '../../scripts/chrome113.ts';
import { layout } from '../../scripts/lib/layout.ts';
import { assertLocalBuild, LOCAL_BUILD_COMMAND } from '../../scripts/local-build.ts';

// The frame profile runs the wall frame's engine (Chrome 113, see scripts/chrome113.ts) so its budgets are measured on it.
const c113 = chrome113();
if (!c113.path) console.warn(`\n[quality] Chrome ${c113.version} is not installed: the frame profile uses the bundled Chromium, NOT the frame's engine. Run: npm run chrome113\n`);

// The quality harness: journeys, scans and resilience checks with budgets (see budgets.ts and docs/quality/bar.md).
// Separate from the functional e2e config; its specs are *.quality.ts so `npm run e2e` never picks them up.
// One worker and no parallelism: timings are only comparable when nothing else competes for the CPU.
const projectFilter = process.env.QUALITY_PROJECTS?.split(',').filter(Boolean);
// QUALITY_SKIP_BUILD=1 (npm run verify): serve the local build the verify run already made (scripts/local-build.ts) instead of rebuilding.
const skipBuild = process.env.QUALITY_SKIP_BUILD === '1';
if (skipBuild) assertLocalBuild();
const reset = layout.script('db:reset');
const preview = layout.script('preview');
const projects = [
  { name: 'phone', use: { ...devices['iPhone 13'], browserName: 'webkit' as const, viewport: VIEWPORTS.phone } },
  {
    name: 'phone-throttled',
    use: { ...devices['Pixel 5'], browserName: 'chromium' as const, viewport: VIEWPORTS['phone-throttled'], deviceScaleFactor: 3 },
  },
  { name: 'frame', use: { browserName: 'chromium' as const, viewport: VIEWPORTS.frame, hasTouch: true, deviceScaleFactor: 1, ...chrome113Launch() } },
].filter((p) => !projectFilter || projectFilter.includes(p.name));

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.quality.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  // Gate mode (the default) retries a failed test once. Timings on a shared laptop flake a single frame (a 110 ms frame gap in
  // WebKit, a background task): a miss that does not repeat is noise, a miss that repeats fails the gate. Every retry is
  // recorded (reporter: "Passed only on retry") so nothing is hidden, and the budgets themselves never change.
  // quality:runs (QUALITY_ENFORCE=0) measures, so it does not retry. QUALITY_RETRIES overrides.
  retries: Number(process.env.QUALITY_RETRIES ?? (process.env.QUALITY_ENFORCE === '0' ? 0 : 1)),
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['./reporter.ts']],
  // QUALITY_OUT_DIR: a private results folder so parallel scan runs (each with its own QUALITY_PORT and FD_STATE_DIR) never collide
  outputDir: process.env.QUALITY_OUT_DIR ?? layout.rootPath('test-results/quality'),
  use: { baseURL: BASE, trace: 'retain-on-failure', actionTimeout: 20_000 },
  projects,
  webServer: {
    // Fresh local DB + example household, a production build of the local env (mocks, fixed clock), then `vite preview` on a
    // dedicated port. QUALITY_SKIP_BUILD=1 serves the build already in dist (no build). QUALITY_REUSE=1 uses a server that is
    // already up (no reset, no build).
    command:
      TARGET === 'dev'
        ? `npm run ${reset} && PORT=${PORT} npm run ${layout.script('dev')}`
        : skipBuild
          ? `npm run ${reset} && PORT=${PORT} npm run ${preview}`
          : `npm run ${reset} && ${LOCAL_BUILD_COMMAND} && PORT=${PORT} npm run ${preview}`,
    // the npm scripts are the repo root's; the harness itself may live in core/
    cwd: layout.root,
    // preview must not see CLOUDFLARE_ENV (the built config is already the local env); the build line sets it inline. The build
    // strips .dev.vars from dist, and the Worker needs SESSION_KEY to sign sessions, so it is copied back (dist is not committed).
    // The quality server has its own state (.wrangler/state-quality), so its db:reset never touches the dev DB or the e2e DBs.
    env: { CLOUDFLARE_ENV: '', FD_NO_INSPECTOR: '1', FD_STATE_DIR: process.env.FD_STATE_DIR ?? '.wrangler/state-quality' },
    url: `${BASE}/api/auth/me`, // 401 once the Worker is serving (/signin is static and answers earlier)
    reuseExistingServer: process.env.QUALITY_REUSE === '1',
    timeout: 300_000,
  },
});
