import type { BrowserContext, Page } from '@playwright/test';
import { resetState, runFeature, runFlow, selectedFromEnv, type Adapter, type Feature } from 'featuremap';
import { adapter } from '../featuremap.adapter.ts';
import { features, journeys } from '../features/index.ts';
import { BUDGETS, THROTTLE } from './budgets.ts';
import { expect, keepTouch, probeSnapshot, test, waitUsable, type Probe, type Recorder, type Profile } from './fixtures.ts';
import { scan, type Offender } from './lib/scan.ts';
import { aroundOp } from './lib/perf.ts';
import { dedupedScansByArea, flowRunsOnProfile, includeFlowForMode, includeScansForMode, parseQualityMode, perfFlowsFor, scannedStates } from './lib/plan.ts';
import { checkWindow, beginWindow, endWindow } from './lib/steps.ts';
import { probeSource } from './lib/probe.ts';

/**
 * The quality harness, driven by the feature map (e2e/features). Two kinds of test, both selected like e2e
 * (`npm run quality -- --feature meals`, `--changed`; env FEATURE_IDS):
 *
 *  1. scans: every feature's scanned states (default state unless `scan: false`; other states with `scan: true`) are reached the way a person
 *     reaches them (the feature's `reach` steps) and scanned for touch targets, input font size and sideways overflow.
 *     Duplicate (reach, session, clock, scenario) signatures are scanned once per device; scans run unthrottled on phone and frame.
 *  2. perf flows: flows with `perf` (journeys J1-J8, slow network, offline, two devices, deploy mid-session). They are ordinary flows whose ops
 *     carry `perf` annotations that lib/perf.ts times and records; budgets are named in budgets.ts.
 *
 * QUALITY_MODE=all|scans|perf|nontimed|timed narrows which suites are declared (default: all).
 */

const chosen = selectedFromEnv(features, adapter);
const all = { features, journeys };
const mode = parseQualityMode(process.env.QUALITY_MODE);

/**
 * The quality fixtures already carry the session of the profile (a phone, or a paired frame): only an explicit session name signs in
 * again. A `frame` state on the frame profile is that paired frame, so the frame's own cookies go back on the page (the fixture's
 * authState) instead of pairing a second frame through an approver browser, whose sign-in was refused in the settings.frame scan.
 */
const qualityAdapter = (profile: Profile, frameCookies: Parameters<BrowserContext['addCookies']>[0]): Adapter => ({
  ...adapter,
  signIn: async (page, session, ctx) => {
    if (!session) return;
    if (session === 'frame' && profile === 'frame') return void (await page.context().addCookies(frameCookies));
    await adapter.signIn(page, session, ctx);
  },
});

const fmt = (os: Offender[], n = 4) => os.slice(0, n).map((o) => `${o.label || o.sel} ${o.w}×${o.h}${o.font ? ` ${o.font}px` : ''}`).join('; ');

async function check(q: Recorder, page: Page, profile: Profile, label: string, step: string, details: unknown[]) {
  const measure = () => scan(page, { touchPx: BUDGETS.touchTargetPx, inputPx: BUDGETS.inputFontPx, floorPx: 0, bodyPx: 0 });
  let r = await measure();
  // a sheet can be measured before it has finished opening: a miss is measured once more, and a real one still fails
  if (r.smallTargets.length || r.smallInputs.length || r.overflowPx > BUDGETS.overflowPx) {
    await page.waitForTimeout(600);
    r = await measure();
  }
  const J = `Scan: ${label}`;
  q.check(J, step, `touch targets < ${BUDGETS.touchTargetPx}px (count of ${r.interactive})`, r.smallTargets.length, 0, { unit: '', note: fmt(r.smallTargets) });
  q.check(J, step, `inputs < ${BUDGETS.inputFontPx}px font (iOS focus zoom)`, r.smallInputs.length, 0, { unit: '', note: fmt(r.smallInputs) });
  q.check(J, step, 'sideways page overflow', r.overflowPx, BUDGETS.overflowPx, { unit: 'px', note: fmt(r.overflowCulprits, 3) });
  if (r.sidewaysScrollers.length) q.info(J, step, 'sideways scrollers', r.sidewaysScrollers.length, '', r.sidewaysScrollers.map((o) => `${o.label || o.sel} ${o.w}→${o.h}px`).join('; '));
  details.push({ state: `${label} · ${step}`, profile, ...r });
}

if (includeScansForMode(mode)) {
  const areas = [...new Set(chosen.filter((f) => scannedStates(f).length).map((f) => f.id.split('.')[0]!))];
  const scanByDevice = {
    phone: dedupedScansByArea(chosen, 'phone'),
    tablet: dedupedScansByArea(chosen, 'tablet'),
  };

  test.describe('scan', () => {
    // Static layout scans never measure CPU/frame timings and only check layout on phone (WebKit) and frame (Chrome 113).
    test.use({ throttleCpu: false });
    test.skip(({ profileName }) => profileName === 'phone-throttled', 'identical 390x844 layout to phone');

    for (const area of areas) {
      const phoneEntries = scanByDevice.phone.get(area) ?? [];
      const tabletEntries = scanByDevice.tablet.get(area) ?? [];
      if (!phoneEntries.length && !tabletEntries.length) continue;

      test(`S ${area}: every surface`, async ({ page, q, profileName, authState }, testInfo) => {
        const device = profileName === 'frame' ? 'tablet' : 'phone';
        const entries = device === 'tablet' ? tabletEntries : phoneEntries;
        test.skip(!entries.length, 'all surfaces already scanned on this device');

        const details: unknown[] = [];
        const ctx = { baseURL: testInfo.project.use.baseURL as string, device };
        const qa = qualityAdapter(profileName, authState.cookies);
        await page.goto('/');
        await waitUsable(page);
        for (const { f, name } of entries) {
          try {
            await runFeature(page, qa, f, name, ctx, { skipChecks: true }, all);
            // the app shell's main (#main); the server-rendered pages (sign-in, pairing, a dead link) have a plain main
            await expect(page.locator('#main, main').first()).toBeVisible();
            await page.waitForFunction(() => (window as unknown as { __q: { settled(): boolean } }).__q.settled(), undefined, { timeout: 10_000 }).catch(() => {});
            await check(q, page, profileName, f.id, name, details);
          } finally {
            await resetState(page, qa, ctx);
          }
        }
        await testInfo.attach('quality-detail', { body: JSON.stringify(details), contentType: 'application/json' });
      });
    }
  });
}

// ---- perf flows ---------------------------------------------------------------------------------------------------

const activeFlows = perfFlowsFor(chosen, journeys, features).filter((x) => includeFlowForMode(x.flow, mode));

function declare(sw: 'allow' | 'block') {
  const group = activeFlows.filter((x) => (x.flow.perf!.sw ?? 'allow') === sw);
  if (!group.length) return;
  test.describe(`flows (service workers ${sw})`, () => {
    test.use({ serviceWorkers: sw });
    for (const { f, flow } of group) {
      const meta = flow.perf!;
      test.describe(() => {
        test.skip(({ profileName }) => !flowRunsOnProfile(flow, profileName), 'not on this profile or layout');
        test(`${meta.journey} · ${f.id}#${flow.name}`, async ({ page, q, profileName, cdp, browser, authState }, testInfo) => {
          const device = profileName === 'frame' ? 'tablet' : 'phone';
          const ctx = { baseURL: testInfo.project.use.baseURL as string, device };
          const J = `${meta.journey} (${f.id})`;
          const qa = qualityAdapter(profileName, authState.cookies);
          const run = (p: Page, rec: Recorder, c: typeof cdp, extra: Parameters<typeof runFlow>[6] = {}) =>
            runFlow(p, qa, f, flow, ctx, all, { aroundOp: aroundOp({ q: rec, profile: profileName, cdp: c, journey: J }), ...extra });
          if (meta.samples && meta.samples > 1) {
            // N cold samples of the same flow, each in a fresh browser context (empty HTTP cache, no service worker), judged on the median
            const use = testInfo.project.use;
            const { browserName: _b, defaultBrowserType: _d, ...opts } = use as typeof use & { defaultBrowserType?: string };
            const state = await page.context().storageState();
            const samples: Probe[] = [];
            for (let i = 0; i < meta.samples; i++) {
              const c = await browser.newContext({ ...opts, storageState: state, serviceWorkers: 'block' });
              try {
                await c.addInitScript(probeSource());
                const p = await c.newPage();
                let session = null as typeof cdp;
                if (browser.browserType().name() === 'chromium') {
                  session = await c.newCDPSession(p);
                  await keepTouch(session, opts.hasTouch);
                  const rate = THROTTLE.cpu[profileName];
                  if (rate > 1) await session.send('Emulation.setCPUThrottlingRate', { rate });
                }
                await run(p, q, session, { beforeOps: undefined, afterOps: async () => void samples.push(await probeSnapshot(p)) });
              } finally {
                await c.close();
              }
            }
            checkWindow(q, J, meta.windowStep ?? 'whole flow', samples);
            return;
          }
          await run(page, q, cdp, {
            beforeOps: meta.window ? async () => beginWindow(page) : undefined,
            afterOps: meta.window || meta.samples === 1 ? async () => void (await endWindow(q, page, J, meta.windowStep ?? 'whole journey')) : undefined,
          });
        });
      });
    }
  });
}
declare('allow');
declare('block');
