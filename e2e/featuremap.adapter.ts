import fs from 'node:fs';
import path from 'node:path';
import { chromium, webkit, type BrowserContext, type Page } from '@playwright/test';
import type { Adapter, RunContext, StateSpec } from 'featuremap';
import { layout } from '../scripts/lib/layout.ts';
import { actions } from './actions/index.ts';
import { loadCloud } from './cloud.ts';
import { DEVICES, type DeviceName } from './devices.ts';
import { PROFILES, pairFrame, signIn, TODAY } from './fixtures.ts';

/**
 * The feature map's adapter for this app (see packages/featuremap/README.md). Everything app-specific lives here:
 * devices (e2e/devices.ts), how to sign in, how to set the clock and data scenarios (the local-only POST /api/test/state of the
 * Worker), and what counts as a route, a sheet and shared code.
 */
const CORE = layout.core;
/** The hosted entry's sign-up helpers (apps/cloud/e2e/actions), when it is the entry under test. */
const cloudActions = await loadCloud<{ signUpBrowser(page: Page, baseURL: string, email: string): Promise<void>; uniqueAddress(name: string): string }>('actions/index.ts');

/** Router patterns in declaration order (packages/core/web/src/router.ts). */
export function routerPatterns(): string[] {
  const src = fs.readFileSync(path.join(CORE, 'packages/core/web/src/router.ts'), 'utf8');
  return [...src.matchAll(/pattern:\s*'([^']+)'/g)].map((m) => m[1]!);
}

/** apps/cloud/web/extensions.ts when the hosted entry is the one under test, else null (the public repo has none). */
const cloudExtensions = (): string | null => (layout.isCloud ? fs.readFileSync(layout.rootPath('apps/cloud/web/extensions.ts'), 'utf8') : null);

/**
 * The pages the cloud entry adds to the core router (apps/cloud/web/extensions.ts): its `routes`, and /settings/<id> for each of its
 * `settingsCards`. Also /welcome, which the cloud's sign-up serves.
 */
export function cloudPatterns(): string[] {
  const src = cloudExtensions();
  if (src === null) return [];
  const cards = /settingsCards:\s*\[([\s\S]*?)\n\s*\],|settingsCards:\s*\[(.*)\]/.exec(src);
  const ids = [...(cards?.[1] ?? cards?.[2] ?? '').matchAll(/\bid:\s*'([^']+)'/g)].map((m) => `/settings/${m[1]!}`);
  return [...new Set(['/welcome', ...[...src.matchAll(/pattern:\s*'([^']+)'/g)].map((m) => m[1]!), ...ids])];
}

/** The sheets the cloud entry adds (apps/cloud/web/extensions.ts, its `sheets` object). */
export function cloudSheetKeys(): string[] {
  const src = cloudExtensions();
  if (src === null) return [];
  const body = /sheets:\s*\{([\s\S]*?)\}/.exec(src)?.[1] ?? '';
  return [...body.matchAll(/^\s*([a-z][a-z-]*)\s*:/gm)].map((m) => m[1]!);
}

/** Keys of sheetRegistry in packages/core/web/src/sheets.ts. */
export function registryKeys(): string[] {
  const src = fs.readFileSync(path.join(CORE, 'packages/core/web/src/sheets.ts'), 'utf8');
  const body = /sheetRegistry\s*=\s*\{([\s\S]*?)\}\s*satisfies/.exec(src)?.[1] ?? '';
  return [...body.matchAll(/^\s*'([^']+)'\s*:/gm)].map((m) => m[1]!);
}

/** Names in packages/core/worker/src/providers/mock-scenarios.ts (read from the source so `featuremap check` catches a typo). */
export const scenarioNames = (): string[] =>
  [...fs.readFileSync(path.join(CORE, 'packages/core/worker/src/providers/mock-scenarios.ts'), 'utf8').matchAll(/^ {2}'([a-z-]+)': \{/gm)].map((m) => m[1]!);

/**
 * phone = Morgan (the primary adult), jamie = another adult, frame = a paired wall frame, visitor = a stranger who has signed up
 * (the sign-up cookie, /welcome): no household yet. The visitor's address is unique to this process, and its cookies are cached like the others'.
 * The visitor exists only on the hosted entry (the self-hosted one has no sign-up).
 */
export const SESSIONS: readonly string[] = ['phone', 'jamie', 'frame', ...(cloudActions ? ['visitor'] : [])];
type Session = string;

const cookieCache = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
// the first state call of a process always posts, so a server left dirty by a crashed run is cleaned
const dirty = new Map<string, boolean>();
// the demo households start on the seeded trial (control-seed-sql.ts): a state with `plan` puts its household on that plan, and the next
// state without one puts it back on the trial
const planDirty = new Map<string, boolean>();
/**
 * The plans a state may name (POST /api/test/plan). The demo households start on `trial`. The route writes the subscription rows the plan
 * needs and refreshes the household from them, so the plan screen and the household's writes show the same plan.
 */
const PLANS = ['trial', 'plus', 'lifetime', 'none'];
/** Plans are the hosted entry's (POST /api/test/plan is its route): a state may name one only there, and nothing resets a plan elsewhere. */
const HOSTED = layout.isCloud;
const SEEDED_PLAN = 'trial';

async function frameSession(page: Page, ctx: RunContext) {
  const browser = page.context().browser();
  if (!browser) throw new Error('frame session needs a browser');
  const approverCtx = await browser.newContext({ baseURL: ctx.baseURL, viewport: { width: 390, height: 844 } });
  try {
    const approver = await approverCtx.newPage();
    await signIn(approver, 'Morgan');
    const name = 'Feature map frame';
    // one lingering device at most: an earlier run's is removed first
    const origin = new URL(ctx.baseURL).origin;
    const { devices } = (await (await approver.request.get('/api/devices')).json()) as { devices: Array<{ id: string; device_name: string }> };
    for (const d of devices.filter((x) => x.device_name === name)) await approver.request.delete(`/api/devices/${d.id}`, { headers: { origin, 'content-type': 'application/json' }, data: {} });
    await pairFrame(approver, page, name);
  } finally {
    await approverCtx.close();
  }
}

/** Dialogs opened by other means than sheets.ts's registry; a feature lists them in `sheets` like registry keys. */
export const EXTRA_SHEETS = ['add-menu', 'lists-switcher', 'recipe-edit', 'add-to-meal-plan'];

export const adapter: Adapter = {
  name: 'family-dashboard',
  devices: Object.keys(DEVICES),
  rootDir: CORE,
  // the host repo's own files (apps/cloud) when the core is its submodule
  extraRootDirs: CORE === layout.root ? [] : [layout.root],
  routes: () => [...routerPatterns(), ...cloudPatterns()],
  // the sheet registry, plus the dialogs that do not go through it (the + menu, the Lists sheet, the recipe edit sheet, add to meal plan)
  sheets: () => [...registryKeys(), ...EXTRA_SHEETS, ...cloudSheetKeys()],
  // a change here can move every screen: --changed runs everything
  sharedGlobs: [
    'packages/core/web/src/shell/**',
    'packages/core/web/src/lib/**',
    'packages/core/web/src/{App,boot,start,api,data,net,clock,layout,router,sheets,icons}.ts{,x}',
    'packages/core/web/src/global.css',
    'packages/core/web/vite.base.ts',
    'packages/core/web/public/**',
    ...(layout.isCloud
      ? ['apps/{self,cloud}/{index.html,vite.config.ts,wrangler.jsonc}', 'apps/{self,cloud}/src/*', 'apps/cloud/web/extensions.ts', 'apps/cloud/e2e/{features,actions}/index.ts']
      : ['apps/self/{index.html,vite.config.ts,wrangler.jsonc,wrangler.example.jsonc}', 'apps/self/src/*']),
    'packages/ui/**',
    'packages/shared/**',
    'packages/featuremap/**',
    'packages/core/worker/src/{index,middleware,env,household}.ts',
    'packages/core/worker/src/{auth,db,providers,lib}/**',
    'packages/core/worker/migrations/**',
    'fixtures/**',
    'e2e/{devices,fixtures,env,global-setup,warm,features.spec,featuremap.adapter,featuremap.config}.ts',
    'e2e/features/index.ts',
  ],
  specGlobs: ['e2e/*.spec.ts', 'e2e/quality/*.quality.ts'],

  defaultURL: () => process.env.FEATUREMAP_URL ?? `http://localhost:${process.env.PORT ?? 5173}`,

  async signIn(page, session, ctx) {
    const kind = (session ?? 'phone') as Session;
    const key = `${ctx.baseURL}|${kind}`;
    const cached = cookieCache.get(key);
    // a stranger has no household session: the page's own cookies (a scan starts signed in) go first, or /signin sends the browser away
    if (kind === 'visitor') await page.context().clearCookies();
    if (cached) {
      await page.context().addCookies(cached);
      return;
    }
    if (kind === 'visitor') await cloudActions!.signUpBrowser(page, ctx.baseURL, cloudActions!.uniqueAddress('visitor'));
    else if (kind === 'frame') await frameSession(page, ctx);
    else await signIn(page, kind === 'jamie' ? 'Jamie' : 'Morgan');
    cookieCache.set(key, await page.context().cookies());
  },

  async setState(page, spec, ctx) {
    const clean = !spec.clock && !spec.scenario;
    const key = ctx.baseURL;
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    // the plan a state needs, or the seeded trial (the reset of one a state set): the visitor has no household to put on a plan.
    // A process starts unsure (undefined), so the first state resets a plan that an earlier run left in the test database.
    const plan = spec.plan ?? SEEDED_PLAN;
    const seeded = plan === SEEDED_PLAN;
    if (HOSTED && spec.session !== 'visitor' && (!seeded || planDirty.get(key) !== false)) {
      let res = await page.context().request.fetch(`${origin}/api/test/plan`, { method: 'POST', headers, data: { plan } });
      // a state whose page starts signed out (the frame's /pair) still sets the household's plan: sign the adult in for it
      // (the feature's reach signs the browser out again before its checks)
      if (res.status() === 401 && !seeded) {
        await signIn(page, 'Morgan');
        res = await page.context().request.fetch(`${origin}/api/test/plan`, { method: 'POST', headers, data: { plan } });
      }
      // a reset from a browser that is not signed in has no household to put back
      if (res.ok()) planDirty.set(key, !seeded);
      else if (!seeded || res.status() !== 401) throw new Error(`POST /api/test/plan failed: ${res.status()} ${(await res.text()).slice(0, 200)}`);
    }
    // a visitor has no household, so the test API (behind the sign-in gate) is not theirs to call; a clean state changes nothing
    if (clean && (spec.session === 'visitor' || dirty.get(key) === false)) return;
    const res = await page.context().request.fetch(`${origin}/api/test/state`, {
      method: 'POST',
      headers,
      data: { clock: spec.clock ?? null, scenario: spec.scenario ?? null },
    });
    // a clean reset from a browser that is not signed in (a visitor after a test) has no state of its own to put back
    if (clean && res.status() === 401) return;
    if (!res.ok()) throw new Error(`POST /api/test/state failed: ${res.status()} ${(await res.text()).slice(0, 200)}`);
    dirty.set(key, !clean);
  },

  validateState(spec: StateSpec) {
    if (spec.session !== undefined && !SESSIONS.includes(spec.session)) return `session "${spec.session}" is not one of ${SESSIONS.join(', ')}`;
    if (spec.plan !== undefined && !HOSTED) return `plan "${String(spec.plan)}": plans are the hosted entry's (apps/cloud)`;
    if (spec.plan !== undefined && !(PLANS as readonly unknown[]).includes(spec.plan)) return `plan "${String(spec.plan)}" is not ${PLANS.join(', ')}`;
    if (spec.clock !== undefined && (!/(Z|[+-]\d\d:\d\d)$/.test(spec.clock) || Number.isNaN(Date.parse(spec.clock)))) return `clock "${spec.clock}" must be an ISO time with an offset`;
    const known = scenarioNames();
    const bad = [spec.scenario ?? []].flat().filter((s) => !known.includes(s));
    return bad.length ? `unknown scenario ${bad.join(', ')} (known: ${known.join(', ')})` : null;
  },

  // per-device data for {name} in flows: the e2e profile (each device has its own kid, free weeks, photo, cook recipe) and the pinned day
  vars(device) {
    const p = PROFILES[device]!;
    return { today: TODAY, kid: p.kid, kidId: p.kidId, email: p.email, photo: p.photo, planWeek: p.weeks.plan, shopWeek: p.weeks.shop, cookRecipe: p.cook.recipe, cookTimer: p.cook.timer };
  },
  actions,

  async open(device, ctx) {
    const d = DEVICES[device as DeviceName];
    if (!d) throw new Error(`unknown device "${device}"`);
    const { browserName, launchOptions, ...contextOptions } = d as typeof d & { launchOptions?: Parameters<typeof chromium.launch>[0] };
    const browser = await (browserName === 'webkit' ? webkit : chromium).launch(launchOptions);
    const context = await browser.newContext({ ...contextOptions, baseURL: ctx.baseURL });
    return { page: await context.newPage(), close: () => browser.close() };
  },
};
