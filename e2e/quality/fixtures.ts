import { expect, test as base, type CDPSession, type Page, type TestInfo } from '@playwright/test';
import { pairFrame, signIn } from '../fixtures.ts';
import { isBenignPageError } from '../page-errors.ts';
import { BUDGETS, THROTTLE, type Profile } from './budgets.ts';

export type { Profile };
import { probeSource } from './lib/probe.ts';

export { expect };

/** Today in the pinned app clock (Monday 2026-10-12 15:20 America/Toronto). */
export const TODAY = '2026-10-12';
export const ENFORCE = process.env.QUALITY_ENFORCE !== '0';

export interface Row {
  journey: string;
  step: string;
  metric: string;
  profile: Profile;
  engine: 'webkit' | 'chromium';
  value: number | string | boolean;
  unit: string;
  budget?: number | string;
  op?: '<=' | '>=' | '==';
  pass: boolean;
  /** hard rows fail the run in enforce mode; info rows are reported only. */
  hard: boolean;
  note?: string;
}

export interface Probe {
  cls: number;
  clsKind: 'layout-shift' | 'proxy' | 'none';
  topShifts: Array<{ v: number; t: number; where: string }>;
  proxyShifts: Array<{ v: number; where: string }>;
  longTask: number;
  longTaskCount: number;
  hasLongTaskApi: boolean;
  maxFrameGap: number;
  slowEvents: Array<{ name: string; d: number; t: number }>;
  taps: Array<{ t0: number; paint: number; result: number | null; ok: boolean }>;
  paints: Record<string, number>;
  lcp: number;
  usable: number;
  rendered: number;
}

export interface Recorder {
  profile: Profile;
  engine: 'webkit' | 'chromium';
  rows: Row[];
  /** Records a metric and (in enforce mode) soft-asserts it against the budget. */
  check(journey: string, step: string, metric: string, value: number, budget: number, opts?: { op?: '<=' | '>='; unit?: string; note?: string; hard?: boolean }): void;
  /** Records a value without a budget (context for the report). */
  info(journey: string, step: string, metric: string, value: number | string | boolean, unit?: string, note?: string): void;
}

export const isFrameProfile = (p: Profile) => p === 'frame';
export const isPhoneProfile = (p: Profile) => p !== 'frame';

// The wall frame is Android: no Apple fonts. Chrome 113 on a Mac spends ~250 ms of the first layout looking up
// `BlinkMacSystemFont` / `system-ui`, which the frame never does, so its profile gets the frame's fonts.
const FRAME_FONTS = 'Roboto, Helvetica, Arial, sans-serif';
function frameFonts(fonts: string): void {
  const set = () => document.documentElement?.style.setProperty('--font', fonts, 'important');
  if (document.documentElement) set();
  else new MutationObserver((_, o) => { if (document.documentElement) { set(); o.disconnect(); } }).observe(document, { childList: true });
}

export const test = base.extend<
  { q: Recorder; profileName: Profile; cdp: CDPSession | null; gotoApp: (path: string) => Promise<void>; throttleCpu: boolean },
  { authState: Awaited<ReturnType<import('@playwright/test').BrowserContext['storageState']>> }
>({
  throttleCpu: [true, { option: true }],
  profileName: async ({}, use, testInfo) => {
    await use(testInfo.project.name as Profile);
  },

  // One sign-in (or frame pairing) per worker; every test's context starts from it.
  authState: [
    async ({ browser }, use, workerInfo) => {
      const profile = workerInfo.project.name as Profile;
      const opts = workerInfo.project.use;
      const ctx = await browser.newContext({ baseURL: opts.baseURL, viewport: opts.viewport, userAgent: opts.userAgent, hasTouch: opts.hasTouch, isMobile: opts.isMobile, deviceScaleFactor: opts.deviceScaleFactor });
      const page = await ctx.newPage();
      let deviceName = '';
      if (profile === 'frame') {
        // a real frame session (device kind 'frame'): pair a second browser to it, as the app's own flow does
        const approverCtx = await browser.newContext({ baseURL: opts.baseURL, viewport: { width: 390, height: 844 } });
        const approver = await approverCtx.newPage();
        await signIn(approver, 'Morgan');
        deviceName = `Quality frame ${Math.random().toString(36).slice(2, 6)}`;
        await pairFrame(approver, page, deviceName);
        const state = await ctx.storageState();
        await ctx.close();
        await use(state);
        // sign the paired device out again
        const res = await approver.request.get('/api/devices');
        if (res.ok()) {
          const { devices } = (await res.json()) as { devices: Array<{ id: string; device_name: string }> };
          for (const d of devices.filter((x) => x.device_name === deviceName)) {
            await approver.request.delete(`/api/devices/${d.id}`, { headers: { origin: opts.baseURL!, 'content-type': 'application/json' }, data: {} });
          }
        }
        await approverCtx.close();
        return;
      }
      await signIn(page, 'Morgan');
      const state = await ctx.storageState();
      await ctx.close();
      await use(state);
    },
    { scope: 'worker', timeout: 120_000 },
  ],

  storageState: async ({ authState }, use) => {
    await use(authState);
  },

  // The probe goes in before any app script runs, in every page of the test's context.
  context: async ({ context, profileName }, use) => {
    await context.addInitScript(probeSource());
    if (profileName === 'frame') await context.addInitScript(frameFonts, FRAME_FONTS);
    await use(context);
  },

  cdp: [
    async ({ page, profileName, browserName, throttleCpu }, use) => {
      if (browserName !== 'chromium') return use(null);
      const cdp = await page.context().newCDPSession(page);
      await keepTouch(cdp, test.info().project.use.hasTouch);
      const rate = throttleCpu ? THROTTLE.cpu[profileName] : 1;
      if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
      await use(cdp);
    },
    { auto: true },
  ],

  // Navigate and wait until the app is usable (shell mounted, no skeleton).
  gotoApp: async ({ page, cdp: _cdp }, use) => {
    await use(async (path: string) => {
      await page.goto(path);
      await waitUsable(page);
    });
  },

  q: async ({ profileName, browserName, page }, use, testInfo) => {
    const rows: Row[] = [];
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      if (!isBenignPageError(e.message)) errors.push(e.message);
    });
    const engine = browserName === 'webkit' ? 'webkit' : 'chromium';
    const rec: Recorder = {
      profile: profileName,
      engine,
      rows,
      check(journey, step, metric, value, budget, o = {}) {
        const op = o.op ?? '<=';
        const pass = op === '<=' ? value <= budget : value >= budget;
        const hard = o.hard ?? true;
        rows.push({ journey, step, metric, profile: profileName, engine, value: round(value), unit: o.unit ?? 'ms', budget, op, pass, hard, note: o.note });
        if (ENFORCE && hard) expect.soft(value, `${journey} / ${step}: ${metric} ${op} ${budget}${o.unit ?? 'ms'}`)[op === '<=' ? 'toBeLessThanOrEqual' : 'toBeGreaterThanOrEqual'](budget);
      },
      info(journey, step, metric, value, unit = '', note) {
        rows.push({ journey, step, metric, profile: profileName, engine, value: typeof value === 'number' ? round(value) : value, unit, pass: true, hard: false, note });
      },
    };
    await use(rec);
    rec.check('all', 'whole test', 'uncaught page errors', errors.length, 0, { unit: '', note: errors.slice(0, 2).join(' | ') || undefined });
    await attachRows(testInfo, rows);
  },
});

const round = (n: number) => Math.round(n * 1000) / 1000;

export async function attachRows(testInfo: TestInfo, rows: Row[]) {
  await testInfo.attach('quality-rows', { body: JSON.stringify(rows), contentType: 'application/json' });
}

/** Waits for the probe's "usable" signal (shell mounted, content in, nothing loading) and returns when it was reached. */
export async function waitUsable(page: Page, timeout = 30_000): Promise<number> {
  await page.waitForFunction(() => (window as unknown as { __q: { usable: number } }).__q.usable > 0, undefined, { timeout });
  return page.evaluate(() => (window as unknown as { __q: { usable: number } }).__q.usable);
}

/**
 * Chrome 113 (the frame's engine) drops the touch screen's media features ((pointer: coarse) turns false) when a CDP session
 * attaches, so the app would render its mouse layout. Switching touch emulation on through the session restores it.
 */
export async function keepTouch(cdp: CDPSession, hasTouch: boolean | undefined) {
  if (hasTouch) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
}

export const probeReset = (page: Page) => page.evaluate(() => (window as unknown as { __q: { reset(): void } }).__q.reset());
export const probeSnapshot = (page: Page) => page.evaluate(() => (window as unknown as { __q: { snapshot(): unknown } }).__q.snapshot()) as Promise<Probe>;

/**
 * Click a locator and measure tap -> response. `until` is a JS expression (as a string, evaluated in the page) that becomes
 * true when the response is on screen (e.g. an item appears). Returns ms from the click event to the frame that shows it,
 * and to the first frame of any kind after the tap.
 */
export async function tap(
  page: Page,
  action: () => Promise<unknown>,
  until: string,
): Promise<{ toPaint: number; toResult: number | null }> {
  // evaluated as a protocol expression (not eval in the page): the app's CSP has no 'unsafe-eval'
  const n = await page.evaluate(() => (window as unknown as { __q: { taps: unknown[] } }).__q.taps.length);
  await page.evaluate(`window.__q.arm(() => (${until}))`);
  await action();
  // the in-page loop gives up after 8 s; wait for it to land
  await page.waitForFunction(
    (count) => {
      const t = (window as unknown as { __q: { taps: Array<{ result: number | null; t0: number }> } }).__q.taps;
      const last = t[t.length - 1];
      return t.length > count && !!last && (last.result != null || performance.now() - last.t0 > 8500);
    },
    n,
    { timeout: 15_000 },
  );
  return page.evaluate(() => {
    const t = (window as unknown as { __q: { taps: Array<{ paint: number; result: number | null }> } }).__q.taps;
    const last = t[t.length - 1]!;
    return { toPaint: last.paint, toResult: last.result };
  });
}

/**
 * Measures how long after a click the UI is fully settled: an expected element is visible, nothing is loading and no
 * entrance animation is still running. Poll is per animation frame, in the page.
 */
export async function settle(page: Page, action: () => Promise<unknown>, expectedCss: string): Promise<number> {
  const marker = `__settle_${Math.random().toString(36).slice(2, 8)}`;
  await page.evaluate(
    ([m, sel]) => {
      const w = window as unknown as Record<string, unknown> & { __q: { settled(): boolean } };
      w[m!] = null;
      document.addEventListener(
        'click',
        (ev) => {
          const t0 = ev.timeStamp;
          let stable = 0;
          const tick = () =>
            requestAnimationFrame(() => {
              const el = document.querySelector(sel!);
              const r = el?.getBoundingClientRect();
              const ok = !!el && !!r && r.width > 0 && r.height > 0 && w.__q.settled();
              stable = ok ? stable + 1 : 0;
              if (stable >= 1) w[m!] = performance.now() - t0;
              else if (performance.now() - t0 < 10_000) tick();
              else w[m!] = -1;
            });
          tick();
        },
        { capture: true, once: true },
      );
    },
    [marker, expectedCss] as const,
  );
  await action();
  await page.waitForFunction((m) => (window as unknown as Record<string, unknown>)[m] != null, marker, { timeout: 15_000 });
  const v = await page.evaluate((m) => (window as unknown as Record<string, number>)[m]!, marker);
  return v < 0 ? Number.POSITIVE_INFINITY : v;
}

/** Slow network for the app's own API calls (every /api request waits `ms` first), plus a way to switch it off. */
export async function delayApi(page: Page, ms = BUDGETS.slowNetworkDelayMs, filter: RegExp = /\/api\//) {
  // context-level: WebKit applies page.route delays to fewer requests than context.route
  const ctx = page.context();
  const handler = async (route: import('@playwright/test').Route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue().catch(() => {});
  };
  await ctx.route(filter, handler);
  return () => ctx.unroute(filter, handler);
}

export async function api<T = unknown>(page: Page, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, data?: unknown): Promise<T> {
  const origin = new URL(page.url() === 'about:blank' ? (test.info().project.use.baseURL as string) : page.url()).origin;
  const res = await page.request.fetch(origin + path, {
    method,
    headers: { origin, accept: 'application/json', 'content-type': 'application/json' },
    data: method === 'GET' ? undefined : (data ?? {}),
  });
  const text = await res.text();
  if (!res.ok()) throw new Error(`${method} ${path} failed: ${res.status()} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Unique per run so concurrent profiles and reruns never collide. */
export const uniq = (profile: string) => `${profile.slice(0, 2)}${Math.random().toString(36).slice(2, 6)}`;

/** Runs undo functions after the test, last first (errors ignored). */
export function cleaner() {
  const undo: Array<() => Promise<unknown>> = [];
  return {
    add: (fn: () => Promise<unknown>) => undo.push(fn),
    run: async () => {
      for (const fn of undo.reverse()) await fn().catch(() => undefined);
    },
  };
}
