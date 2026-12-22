import path from 'node:path';
import { expect, type Locator, type Page, type Request, type Route } from '@playwright/test';
import { globToRegExp } from './glob.ts';
import type { Adapter, Check, Condition, Feature, Flow, Journey, Metric, Op, RunContext, StateSpec, Step, Target } from './types.ts';

const TIMEOUT = Number(process.env.FEATUREMAP_TIMEOUT_MS ?? 10_000);

export const STEP_KEYS = ['goto', 'reload', 'back', 'tap', 'fill', 'select', 'focus', 'hover', 'press', 'wait', 'sleep', 'drag', 'pointer', 'scroll', 'viewport', 'offline', 'network', 'upload', 'event', 'api', 'repeat', 'read', 'measure', 'open', 'on', 'group', 'flow', 'reach', 'do'];
/** layout rounds to fractions of a pixel: a 43.99 px box meets a 44 px minimum */
const SUBPIXEL = 0.5;

export const CHECK_KEYS = ['visible', 'notVisible', 'count', 'text', 'notText', 'url', 'checked', 'unchecked', 'focused', 'enabled', 'anyOf', 'pageErrors', 'inViewport', 'attr', 'value', 'order', 'style', 'box', 'compare', 'topmost', 'api'];
/** `api` is both a step (a call) and a check (poll the response): the check form has no `method`/`body`/`as`. */
export const isCheck = (op: Op): op is Check => {
  const keys = Object.keys(op);
  if ('api' in op) return !!(op.api as { pick?: unknown; count?: unknown; min?: unknown; contentType?: unknown }).pick || (op.api as { count?: unknown }).count !== undefined || (op.api as { min?: unknown }).min !== undefined || !!(op.api as { contentType?: unknown }).contentType;
  return keys.some((k) => CHECK_KEYS.includes(k) && k !== 'api') && !keys.some((k) => STEP_KEYS.includes(k));
};

// ---------------------------------------------------------------------------------------------------------------- variables

export interface Env {
  page: Page;
  adapter: Adapter;
  ctx: RunContext;
  vars: Record<string, unknown>;
  undo: Op[];
  peers: Map<string, { page: Page; close(): Promise<void> }>;
  /** uncaught page errors per page name ('main' and each `open`ed page) */
  errors: Map<string, string[]>;
  routes: Map<string, { match: RegExp | string; handler: (route: Route) => Promise<void> }>;
  /** non-GET requests of the main page that have not finished */
  writes: Set<Request>;
  features: Feature[];
  journeys: Journey[];
  /** where we are, for error messages */
  where: string;
  /** feature/flow nesting guard */
  depth: number;
  /** quality: runs an op carrying `perf` (times it, records rows); must call `exec` exactly once unless it swallows a failure on purpose */
  aroundOp?: (op: Op, exec: () => Promise<void>, env: Env) => Promise<void>;
}

const lookup = (vars: Record<string, unknown>, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), vars);

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** {name}, {obj.field}, {n+1}, {day+3d}. `{{` is not special: only {identifier...} is replaced, so regexes like \d{2} are safe. */
export function interpolate(s: string, vars: Record<string, unknown>): string {
  return s.replace(/\{([A-Za-z_][\w.]*)(?:([+-])(\d+)(d)?)?\}/g, (_m, name: string, sign?: string, n?: string, d?: string) => {
    const v = lookup(vars, name);
    if (v === undefined) throw new Error(`unknown variable {${name}} (known: ${Object.keys(vars).join(', ')})`);
    if (!sign) return String(v);
    const k = Number(n) * (sign === '-' ? -1 : 1);
    return d ? addDays(String(v), k) : String(Number(v) + k);
  });
}

const LAZY = new Set(['ops', 'undo']);
function deep<T>(x: T, vars: Record<string, unknown>): T {
  if (typeof x === 'string') return interpolate(x, vars) as unknown as T;
  if (Array.isArray(x)) return x.map((i) => deep(i, vars)) as unknown as T;
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, LAZY.has(k) ? v : deep(v, vars)])) as T;
  return x;
}

// ------------------------------------------------------------------------------------------------------------------ locate

function matcher(name: string | undefined): string | RegExp | undefined {
  if (name === undefined) return undefined;
  const m = /^\/(.+)\/([dgimsuvy]*)$/.exec(name);
  return m ? new RegExp(m[1]!, m[2]) : name;
}

/** The element(s) a Target names (`many`: all matches; otherwise the nth, default first). */
export function locate(page: Page, t: Target, many = false): Locator {
  const exact = t.exact ?? false;
  const name = matcher(t.name);
  const root: Page | Locator = t.in ? locate(page, t.in) : page;
  let l: Locator;
  if (t.role) {
    const opts: Parameters<Page['getByRole']>[1] = { exact };
    if (name !== undefined) opts.name = name;
    for (const k of ['level', 'checked', 'pressed', 'expanded', 'selected'] as const) if (t[k] !== undefined) (opts as Record<string, unknown>)[k] = t[k];
    l = root.getByRole(t.role as Parameters<Page['getByRole']>[0], opts);
  }
  else if (t.label !== undefined) l = root.getByLabel(matcher(t.label)!, { exact });
  else if (t.text !== undefined) l = root.getByText(matcher(t.text)!, { exact });
  else if (t.testId) l = root.getByTestId(t.testId);
  else if (t.css) l = root.locator(t.css);
  else throw new Error(`target needs role, label, text, testId or css: ${JSON.stringify(t)}`);
  if (t.has) l = l.filter({ has: locate(page, t.has, true) });
  if (t.hasNot) l = l.filter({ hasNot: locate(page, t.hasNot, true) });
  if (t.hasText) l = l.filter({ hasText: matcher(t.hasText)! });
  if (t.visible) l = l.filter({ visible: true });
  for (let i = 0; i < (t.up ?? 0); i++) l = l.locator('xpath=..');
  return many ? l : l.nth(t.nth ?? 0);
}

const describe = (x: unknown) => JSON.stringify(x);
const applies = (x: { layouts?: string[] }, device: string) => !x.layouts || x.layouts.includes(device);
const toRe = (s: string) => {
  const m = /^\/(.+)\/([dgimsuvy]*)$/.exec(s);
  return m ? new RegExp(m[1]!, m[2]) : null;
};

const num = (x: string | number, vars: Record<string, unknown>): number => {
  const s = typeof x === 'number' ? String(x) : interpolate(x, vars);
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(?:([+-])\s*(\d+(?:\.\d+)?))?\s*$/.exec(s);
  if (!m) throw new Error(`not a number: "${s}"`);
  return Number(m[1]) + (m[2] ? (m[2] === '-' ? -1 : 1) * Number(m[3]) : 0);
};
const holds = (a: number | string, op: Condition['op'], b: number | string) =>
  ({ '==': a === b, '!=': a !== b, '>': a > b, '>=': a >= b, '<': a < b, '<=': a <= b })[op];

const origin = (env: Env) => new URL(env.ctx.baseURL).origin;

async function callApi(env: Env, page: Page, call: { method?: string; path: string; body?: unknown }) {
  const o = origin(env);
  const method = call.method ?? 'GET';
  return page.context().request.fetch(`${o}${call.path}`, {
    method,
    headers: { origin: o, accept: 'application/json', 'content-type': 'application/json' },
    data: method === 'GET' ? undefined : (call.body ?? {}),
  });
}

// ------------------------------------------------------------------------------------------------------------ pointers

const lastPointer = new WeakMap<Page, { x: number; y: number }>();

async function point(page: Page, t: Target, offset: { x?: number; y?: number } | undefined, yDefault: 'meal' | number): Promise<{ x: number; y: number }> {
  const loc = locate(page, t);
  const b = (await loc.boundingBox())!;
  if (!b) throw new Error(`no box for ${describe(t)}`);
  const fx = offset?.x ?? 0.5;
  const y = offset?.y !== undefined ? b.y + b.height * offset.y : yDefault === 'meal' ? b.y + Math.min(b.height / 2, 60) : b.y + b.height * yDefault;
  return { x: b.x + b.width * fx, y };
}

async function touchEvent(page: Page, type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number) {
  await page.evaluate(
    ([t, px, py]) => {
      const target = document.elementFromPoint(px as number, py as number) ?? document.body;
      target.dispatchEvent(new PointerEvent(t as string, { pointerId: 9, pointerType: 'touch', isPrimary: true, clientX: px as number, clientY: py as number, bubbles: true, cancelable: true, button: 0 }));
    },
    [type, x, y] as const,
  );
}

async function makeRoom(page: Page, from: Locator) {
  await from.scrollIntoViewIfNeeded();
  // both ends of the drag should fit on a phone screen: put the source near the top
  await from.evaluate((el) => window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - 130));
}

async function pointerOp(page: Page, p: { mode?: 'mouse' | 'touch'; action: 'down' | 'move' | 'up'; at?: Target; offset?: { x?: number; y?: number }; steps?: number }) {
  const prev = lastPointer.get(page) ?? { x: 0, y: 0 };
  const to = p.at ? await point(page, p.at, p.offset, 0.5) : { x: prev.x + (p.offset?.x ?? 0), y: prev.y + (p.offset?.y ?? 0) };
  if (p.mode === 'touch') await touchEvent(page, `pointer${p.action}`, to.x, to.y);
  else {
    if (p.action === 'down') {
      await page.mouse.move(to.x, to.y);
      await page.mouse.down();
    } else if (p.action === 'move') await page.mouse.move(to.x, to.y, { steps: p.steps ?? 1 });
    else {
      if (p.at || p.offset) await page.mouse.move(to.x, to.y);
      await page.mouse.up();
    }
  }
  lastPointer.set(page, to);
}

async function dragOp(page: Page, d: NonNullable<Extract<Step, { drag: unknown }>['drag']>) {
  const from = locate(page, d.from);
  await makeRoom(page, from);
  const a = await point(page, d.from, d.fromY === undefined ? undefined : { y: d.fromY }, 'meal');
  const b = await point(page, d.to, d.toY === undefined ? undefined : { y: d.toY }, 'meal');
  if (d.mode === 'touch') {
    await touchEvent(page, 'pointerdown', a.x, a.y);
    await page.waitForTimeout(d.hold ?? 500);
    await touchEvent(page, 'pointermove', a.x, a.y + 20);
    await touchEvent(page, 'pointermove', b.x, b.y);
    if (d.end !== 'hold') await touchEvent(page, 'pointerup', b.x, b.y);
  } else {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    if (d.hold) await page.waitForTimeout(d.hold);
    await page.mouse.move(a.x + 10, a.y + 14, { steps: 3 });
    await page.mouse.move(b.x, b.y, { steps: 12 });
    if (d.end !== 'hold') await page.mouse.up();
  }
  lastPointer.set(page, b);
}

// ------------------------------------------------------------------------------------------------------------------ ops

async function metric(page: Page, what: Metric, t?: Target): Promise<number> {
  if (!t) {
    return page.evaluate((w) => {
      const d = document.documentElement;
      return ({ scrollY: window.scrollY, scrollMax: d.scrollHeight - window.innerHeight, innerHeight: window.innerHeight, innerWidth: window.innerWidth, scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, scrollHeight: d.scrollHeight, clientHeight: d.clientHeight } as Record<string, number>)[w] ?? NaN;
    }, what);
  }
  if (what === 'count') return locate(page, t, true).count();
  return locate(page, t).evaluate((el, w) => {
    const r = el.getBoundingClientRect();
    return ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, styleTop: parseFloat((el as HTMLElement).style.top) } as Record<string, number>)[w] ?? NaN;
  }, what);
}

async function pollUntil<T>(read: () => Promise<T>, until: Condition | undefined, vars: Record<string, unknown>, timeout: number, label: string): Promise<T> {
  if (!until) return read();
  const want = typeof until.value === 'number' ? until.value : (() => { try { return num(until.value, vars); } catch { return interpolate(until.value as string, vars); } })();
  const end = Date.now() + timeout;
  let last: T = await read();
  while (!holds(last as number | string, until.op, want)) {
    if (Date.now() > end) throw new Error(`${label}: last value ${String(last)} never satisfied ${until.op} ${String(want)}`);
    await new Promise((r) => setTimeout(r, 150));
    last = await read();
  }
  return last;
}

export async function doStep(env: Env, step: Step): Promise<void> {
  const { page, ctx } = env;
  const timeout = ctx.timeout ?? TIMEOUT;
  const s = deep(step, env.vars) as Step;
  if ('goto' in s) {
    await page.goto(s.goto);
    await page.waitForLoadState('load');
  } else if ('reload' in s) await page.reload();
  else if ('back' in s) await page.goBack();
  else if ('tap' in s) await locate(page, s.tap).click({ timeout });
  else if ('fill' in s) await locate(page, s.fill).fill(s.fill.value, { timeout });
  else if ('select' in s) await locate(page, s.select).selectOption(s.select.value, { timeout });
  else if ('focus' in s) await locate(page, s.focus).focus({ timeout });
  else if ('hover' in s) await locate(page, s.hover).hover({ timeout });
  else if ('press' in s) {
    const p = typeof s.press === 'string' ? { key: s.press } : s.press;
    if (p.on) await locate(page, p.on).focus({ timeout });
    for (let i = 0; i < (p.repeat ?? 1); i++) await page.keyboard.press(p.key);
  } else if ('wait' in s) await locate(page, s.wait).waitFor({ state: 'visible', timeout });
  else if ('sleep' in s) await page.waitForTimeout(s.sleep);
  else if ('drag' in s) await dragOp(page, s.drag);
  else if ('pointer' in s) await pointerOp(page, s.pointer);
  else if ('scroll' in s) {
    const to = s.scroll.to;
    if (s.scroll.target) await locate(page, s.scroll.target).evaluate((el, t) => ((el as HTMLElement).scrollTop = t === 'top' ? 0 : t === 'bottom' ? (el as HTMLElement).scrollHeight : t), to);
    else await page.evaluate((t) => window.scrollTo(0, t === 'top' ? 0 : t === 'bottom' ? document.documentElement.scrollHeight : t), to);
  } else if ('viewport' in s) await page.setViewportSize(s.viewport);
  else if ('offline' in s) {
    await page.context().setOffline(s.offline);
    // engines don't reliably fire online/offline on the window when the context's network flips: fire it, as a real device would
    await page.evaluate((off) => window.dispatchEvent(new Event(off ? 'offline' : 'online')), s.offline);
  }
  else if ('network' in s) {
    const n = s.network;
    const prev = env.routes.get(n.match);
    if (prev) {
      await page.context().unroute(prev.match, prev.handler);
      env.routes.delete(n.match);
    }
    if (!n.off) {
      const match = n.match.startsWith('/') && n.match.endsWith('/') ? new RegExp(n.match.slice(1, -1)) : n.match;
      let navigated = false;
      if (n.untilNavigation) page.on('request', (r) => { if (r.isNavigationRequest()) navigated = true; });
      const handler = async (route: Route) => {
        if (n.abort) return route.abort().catch(() => {});
        if (n.fulfill && !navigated) return route.fulfill({ status: n.fulfill.status, contentType: n.fulfill.contentType, body: n.fulfill.body ?? 'Not found', headers: { 'cache-control': 'no-store' } }).catch(() => {});
        if (n.delay) await new Promise((r) => setTimeout(r, n.delay));
        await route.continue().catch(() => {});
      };
      await page.context().route(match, handler);
      env.routes.set(n.match, { match, handler });
    }
  } else if ('upload' in s) await locate(page, s.upload.target).setInputFiles(s.upload.files.map((f) => (path.isAbsolute(f) ? f : path.join(env.adapter.rootDir, f))), { timeout }); // relative to the project root, wherever Playwright runs
  else if ('event' in s) await page.evaluate(({ on, type }) => (on === 'visualViewport' ? window.visualViewport : on === 'document' ? document : window)?.dispatchEvent(new Event(type)), s.event);
  else if ('api' in s) {
    const a = s.api;
    const res = await callApi(env, page, a);
    const text = await res.text();
    const ok = a.status ? res.status() === a.status : res.ok();
    if (!ok) throw new Error(`${a.method ?? 'GET'} ${a.path} answered ${res.status()} ${text.slice(0, 200)}`);
    if (a.as) env.vars[a.as] = text ? JSON.parse(text) : undefined;
  } else if ('repeat' in s) {
    for (const v of s.repeat.values) {
      env.vars[s.repeat.as] = v;
      for (const op of s.repeat.ops) await runOp(env, op);
    }
  } else if ('read' in s) {
    const r = s.read;
    env.vars[r.as] = await pollUntil(
      async () => {
        const text = r.attr ? ((await locate(page, r.target).getAttribute(r.attr, { timeout })) ?? '') : (await locate(page, r.target).innerText({ timeout })).trim();
        const m = r.regex ? new RegExp(r.regex).exec(text) : null;
        if (r.regex && !m) throw new Error(`text "${text.slice(0, 80)}" does not match /${r.regex}/`);
        const got = m ? (m[1] ?? m[0]) : text;
        return r.number ? Number(got) : got;
      },
      r.until,
      env.vars,
      timeout,
      `read ${r.as}`,
    );
  } else if ('measure' in s) env.vars[s.measure.as] = await pollUntil(() => metric(page, s.measure.what, s.measure.target), s.measure.until, env.vars, timeout, `measure ${s.measure.as}`);
  else if ('open' in s) {
    const o = s.open;
    const device = o.device ?? ctx.device;
    const peer = env.adapter.openPeer ? await env.adapter.openPeer(page, device, ctx) : await defaultPeer(page, ctx);
    env.peers.set(o.as, peer);
    const errs: string[] = [];
    env.errors.set(o.as, errs);
    peer.page.on('pageerror', (e) => errs.push(e.message));
    if (o.signedIn !== false) await env.adapter.signIn(peer.page, o.session, { ...ctx, device });
  } else if ('on' in s) {
    const peer = env.peers.get(s.on.page);
    if (!peer) throw new Error(`no open page named "${s.on.page}" (use { open: { as } } first)`);
    const saved = env.page;
    env.page = peer.page;
    try {
      for (const op of s.on.ops) await runOp(env, op);
    } finally {
      env.page = saved;
    }
  } else if ('group' in s) {
    for (const op of s.group) await runOp(env, op);
  } else if ('flow' in s) {
    if (env.depth > 6) throw new Error('flows nest too deeply');
    const [fid, name] = s.flow.split('#');
    const owner = [...env.features, ...env.journeys].find((f) => f.id === fid);
    const flow = owner && 'flows' in owner ? (owner.flows ?? []).find((f) => f.name === name) : (owner as Journey | undefined)?.name === name ? (owner as Journey) : undefined;
    if (!flow) throw new Error(`no flow "${s.flow}"`);
    env.depth++;
    try {
      for (const op of flow.ops.filter((o) => applies(o, ctx.device))) await runOp(env, op);
    } finally {
      env.depth--;
    }
  } else if ('reach' in s) {
    const f = env.features.find((x) => x.id === (s as { reach: string }).reach);
    if (!f) throw new Error(`no feature "${s.reach}"`);
    const state = f.states[(s as { state?: string }).state ?? 'default'] ?? {};
    for (const st of featureSteps(f, state, ctx.device)) await runOp(env, st);
  } else if ('do' in s) {
    const action = env.adapter.actions?.[s.do.name];
    if (!action) throw new Error(`the adapter has no action "${s.do.name}" (known: ${Object.keys(env.adapter.actions ?? {}).join(', ') || 'none'})`);
    const r = await action({ page, args: s.do.args ?? {}, ctx, vars: env.vars });
    if (s.do.as) env.vars[s.do.as] = r;
  } else throw new Error(`unknown step ${describe(step)}`);
}

async function defaultPeer(page: Page, ctx: RunContext) {
  const browser = page.context().browser();
  if (!browser) throw new Error('a second page needs a browser (the adapter can supply openPeer)');
  const vp = page.viewportSize();
  const context = await browser.newContext({ baseURL: ctx.baseURL, viewport: vp ?? { width: 1280, height: 800 }, hasTouch: true });
  return { page: await context.newPage(), close: () => context.close() };
}

export async function doCheck(env: Env, check: Check): Promise<void> {
  const { page, ctx } = env;
  const timeout = ctx.timeout ?? TIMEOUT;
  const c = deep(check, env.vars) as Check;
  const textOf = (s: string) => toRe(s) ?? s;
  if ('visible' in c) await expect(locate(page, c.visible)).toBeVisible({ timeout });
  else if ('notVisible' in c) await expect(locate(page, c.notVisible)).toBeHidden({ timeout });
  else if ('count' in c) {
    const { n, min, ...t } = c.count;
    if (n !== undefined) await expect(locate(page, t, true)).toHaveCount(num(n, env.vars), { timeout });
    else await expect.poll(() => locate(page, t, true).count(), { timeout }).toBeGreaterThanOrEqual(min ?? 1);
  } else if ('text' in c) await expect(page.locator('body')).toContainText(textOf(c.text), { timeout });
  else if ('notText' in c) await expect(page.locator('body')).not.toContainText(textOf(c.notText), { timeout });
  else if ('url' in c) {
    const re = toRe(c.url) ?? globToRegExp(c.url.startsWith('/') ? c.url : `/${c.url}`);
    await expect.poll(() => {
      const u = new URL(page.url());
      return re.test(u.pathname + u.search) || re.test(u.pathname);
    }, { timeout, message: `url ${c.url}, now ${page.url()}` }).toBe(true);
  } else if ('checked' in c) await expect(locate(page, c.checked)).toBeChecked({ timeout });
  else if ('unchecked' in c) await expect(locate(page, c.unchecked)).not.toBeChecked({ timeout });
  else if ('focused' in c) await expect(locate(page, c.focused)).toBeFocused({ timeout });
  else if ('enabled' in c) await expect(locate(page, c.enabled)).toBeEnabled({ timeout });
  else if ('anyOf' in c) {
    // poll the alternatives together: the first to hold wins, none within the timeout fails
    const end = Date.now() + timeout;
    let last: unknown;
    for (;;) {
      for (const alt of c.anyOf) {
        try {
          const probe = { ...env, ctx: { ...ctx, timeout: 150 } };
          if (isCheck(alt)) await doCheck(probe, alt);
          else await doStep(probe, alt as Step);
          return;
        } catch (e) {
          last = e;
        }
      }
      if (Date.now() > end) throw new Error(`none of ${c.anyOf.length} alternatives held; last: ${(last instanceof Error ? last.message : String(last)).split('\n')[0]}`);
    }
  } else if ('pageErrors' in c) {
    const errs = env.errors.get(c.pageErrors.page ?? 'main') ?? [];
    if (errs.length > (c.pageErrors.max ?? 0)) throw new Error(`uncaught page errors on ${c.pageErrors.page ?? 'main'}: ${errs.slice(0, 2).join(' | ')}`);
  }
  else if ('inViewport' in c) await expect(locate(page, c.inViewport)).toBeInViewport({ timeout });
  else if ('attr' in c) {
    const a = c.attr;
    const want = a.matches !== undefined ? new RegExp(a.matches) : a.equals!;
    await expect(locate(page, a.target)).toHaveAttribute(a.name, want, { timeout });
  } else if ('value' in c) {
    const v = c.value;
    await expect(locate(page, v.target)).toHaveValue(v.matches !== undefined ? new RegExp(v.matches) : v.equals!, { timeout });
  } else if ('order' in c) {
    const o = c.order;
    const re = o.filter ? new RegExp(o.filter) : null;
    await expect
      .poll(async () => {
        const items = await locate(page, o.target, true).evaluateAll((els, attr) => els.map((e) => (attr ? (e.getAttribute(attr) ?? '') : ((e as HTMLElement).innerText ?? '').trim())), o.attr);
        return re ? items.filter((t) => re.test(t)) : items;
      }, { timeout })
      .toEqual(o.equals);
  } else if ('style' in c) {
    const st = c.style;
    await expect
      .poll(async () => {
        const v = await locate(page, st.target).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), st.prop);
        if (st.equals !== undefined) return v === st.equals;
        if (st.matches !== undefined) return new RegExp(st.matches).test(v);
        const n = parseFloat(v);
        return (st.min === undefined || n >= st.min) && (st.max === undefined || n <= st.max);
      }, { timeout, message: `style ${st.prop} of ${describe(st.target)}` })
      .toBe(true);
  } else if ('box' in c) {
    const b = c.box;
    const rows = await locate(page, b.target, true).evaluateAll(
      (els, spec) =>
        (spec.every ? els : els.slice(0, 1)).map((el) => {
          const r = el.getBoundingClientRect();
          return { tag: el.tagName, w: r.width, h: r.height, font: parseFloat(getComputedStyle(el).fontSize), label: (el.getAttribute('aria-label') ?? (el as HTMLElement).innerText ?? '').slice(0, 30) };
        }),
      { every: !!b.every },
    );
    if (!rows.length) throw new Error(`box: nothing matches ${describe(b.target)}`);
    for (const r of rows) {
      const bad = (what: string, got: number, rule: number) => new Error(`box: ${r.tag} "${r.label}" ${what} ${Math.round(got * 10) / 10}, wanted ${rule}`);
      if (b.minW !== undefined && r.w < b.minW - SUBPIXEL) throw bad('width', r.w, b.minW);
      if (b.maxW !== undefined && r.w > b.maxW) throw bad('width', r.w, b.maxW);
      if (!b.exceptTags?.includes(r.tag)) {
        if (b.minH !== undefined && r.h < b.minH - SUBPIXEL) throw bad('height', r.h, b.minH);
        if (b.maxH !== undefined && r.h > b.maxH) throw bad('height', r.h, b.maxH);
      }
      if (b.minFont !== undefined && r.font < b.minFont) throw bad('font-size', r.font, b.minFont);
    }
  } else if ('compare' in c) {
    const { a, op, b } = c.compare;
    let na: number | string;
    let nb: number | string;
    try {
      na = num(a, env.vars);
      nb = num(b, env.vars);
    } catch {
      if (op !== '==' && op !== '!=') throw new Error(`compare: not numbers: ${describe(c.compare)}`);
      na = interpolate(String(a), env.vars);
      nb = interpolate(String(b), env.vars);
    }
    if (!holds(na, op, nb)) throw new Error(`compare: ${na} ${op} ${nb} is false (${describe(c.compare)})`);
  } else if ('topmost' in c) {
    await expect.poll(() => locate(page, c.topmost).evaluate((el) => { const t = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2); return !!t && el.contains(t); }), { timeout }).toBe(true);
  } else if ('api' in c) {
    const a = c.api;
    await expect
      .poll(async () => {
        const res = await callApi(env, page, a);
        if (a.status !== undefined && res.status() !== a.status) return `status ${res.status()}`;
        if (a.contentType !== undefined && res.headers()['content-type'] !== a.contentType) return `content-type ${res.headers()['content-type']}`;
        if (a.pick === undefined && a.count === undefined && a.min === undefined) return 'ok';
        let data: unknown = await res.json();
        for (const k of (a.pick ?? '').split('.').filter(Boolean)) data = (data as Record<string, unknown>)?.[k];
        let list = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
        if (a.where) list = list.filter((it) => Object.entries(a.where!).every(([k, v]) => String(it[k]) === v));
        if (a.count !== undefined && list.length !== a.count) return `count ${list.length}`;
        if (a.min !== undefined && list.length < a.min) return `count ${list.length}`;
        return 'ok';
      }, { timeout, message: `api ${a.path}` })
      .toBe('ok');
  } else throw new Error(`unknown check ${describe(check)}`);
}

/** Runs one op (step or check), registers its undo when it succeeds. With an `aroundOp` hook (quality) the hook runs the op, so it can time it. */
export async function runOp(env: Env, op: Op): Promise<void> {
  if (!applies(op, env.ctx.device)) return;
  // `timeout` gives this one op longer to find or show its effect (a copy of env: vars, undo and peers are shared)
  const e: Env = op.timeout ? { ...env, ctx: { ...env.ctx, timeout: op.timeout } } : env;
  const exec = async () => {
    if (isCheck(op)) await doCheck(e, op);
    else await doStep(e, op as Step);
  };
  if (env.aroundOp && op.perf) await env.aroundOp(op, exec, env);
  else await exec();
  if (op.undo) env.undo.push(...(op.undo.map((u) => deep(u, env.vars) as Op).reverse()));
}

export const featureSteps = (f: Feature, state: StateSpec, device: string): Op[] =>
  [...f.reach, ...(state.reach ?? [])].filter((s) => applies(s, device));
export const featureChecks = (f: Feature, state: StateSpec, device: string): Check[] =>
  [...f.checks, ...(state.checks ?? [])].filter((c) => applies(c, device));

// ------------------------------------------------------------------------------------------------------------- entry points

const tagFor = () => Math.random().toString(36).slice(2, 6);

export function makeEnv(page: Page, adapter: Adapter, ctx: RunContext, features: Feature[], journeys: Journey[] = [], aroundOp?: Env['aroundOp']): Env {
  const errors = new Map<string, string[]>([['main', []]]);
  page.on('pageerror', (e) => errors.get('main')!.push(e.message));
  // writes still on their way (an optimistic screen shows them first): cleanup waits for them, see `writesDone`
  const writes = new Set<Request>();
  page.on('request', (r) => r.method() !== 'GET' && writes.add(r));
  page.on('requestfinished', (r) => writes.delete(r));
  page.on('requestfailed', (r) => writes.delete(r));
  return {
    page,
    adapter,
    ctx,
    vars: { tag: `${ctx.device}-${tagFor()}`, device: ctx.device, ...(adapter.vars?.(ctx.device) ?? {}) },
    undo: [],
    peers: new Map(),
    errors,
    routes: new Map(),
    writes,
    features,
    journeys,
    where: '',
    depth: 0,
    aroundOp,
  };
}

/** Waits until no write has been in flight for 250 ms (10 s at most), so an undo cannot run ahead of what it undoes. */
async function writesDone(env: Env): Promise<void> {
  const end = Date.now() + 10_000;
  for (let quiet = 0; quiet < 5 && Date.now() < end; quiet = env.writes.size ? 0 : quiet + 1) await new Promise((r) => setTimeout(r, 50));
}

async function teardown(env: Env): Promise<void> {
  const errors: string[] = [];
  await env.page.context().setOffline(false).catch(() => undefined);
  for (const r of env.routes.values()) await env.page.context().unroute(r.match, r.handler).catch(() => undefined);
  env.routes.clear();
  if (env.undo.length) await writesDone(env);
  // undo ops run in reverse order of registration (each op's own list was pushed reversed, so popping gives last-registered first)
  while (env.undo.length) {
    const op = env.undo.pop()!;
    try {
      await runOp({ ...env, undo: [] }, op);
    } catch (e) {
      errors.push(e instanceof Error ? e.message.split('\n')[0]! : String(e));
    }
  }
  for (const p of env.peers.values()) await p.close().catch(() => undefined);
  env.peers.clear();
}

export interface RunHooks {
  /** after step i (0-based) succeeded; `shot` uses it for per-step screenshots */
  afterStep?(i: number, step: Op): Promise<void>;
  /** keep going after a failed check and return the failures instead of throwing */
  softChecks?: boolean;
  /** reach the state but do not run the checks (the quality scans only need the screen) */
  skipChecks?: boolean;
}

const fail = (where: string, what: string, e: unknown) => new Error(`${where} ${what}: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 6).join('\n')}`);

/**
 * Sign in, put the app in the state, run the reach steps and the checks. Errors name the feature, state, device and the
 * step or check that failed. Does NOT reset the state afterwards: call `resetState`.
 */
export async function runFeature(page: Page, adapter: Adapter, f: Feature, stateName: string, ctx: RunContext, hooks: RunHooks = {}, all: { features?: Feature[]; journeys?: Journey[] } = {}): Promise<string[]> {
  const state = f.states[stateName];
  if (!state) throw new Error(`feature ${f.id} has no state "${stateName}" (has: ${Object.keys(f.states).join(', ')})`);
  const where = `[${f.id} · ${stateName} · ${ctx.device}]`;
  const env = makeEnv(page, adapter, ctx, all.features ?? [f], all.journeys);
  try {
    try {
      await adapter.signIn(page, state.session, ctx);
      await adapter.setState(page, state, ctx);
    } catch (e) {
      throw fail(where, 'applying state', e);
    }
    const steps = featureSteps(f, state, ctx.device);
    for (const [i, step] of steps.entries()) {
      try {
        await runOp(env, step);
        await hooks.afterStep?.(i, step);
      } catch (e) {
        throw fail(where, `step ${i + 1}/${steps.length} ${describe(step)}`, e);
      }
    }
    const failures: string[] = [];
    const checks = hooks.skipChecks ? [] : featureChecks(f, state, ctx.device);
    for (const [i, check] of checks.entries()) {
      try {
        await runOp(env, check);
      } catch (e) {
        const err = fail(where, `check ${i + 1}/${checks.length} ${describe(check)}`, e);
        if (!hooks.softChecks) throw err;
        failures.push(err.message);
      }
    }
    return failures;
  } finally {
    await teardown(env);
  }
}

/** Runs one flow (a feature's, or a journey) end to end: sign in, state, ops, then undo and cleanup. */
export async function runFlow(page: Page, adapter: Adapter, owner: { id: string; states?: Record<string, StateSpec> }, flow: Flow, ctx: RunContext, all: { features: Feature[]; journeys?: Journey[] }, hooks: { afterOp?(i: number, op: Op): Promise<void>; aroundOp?: Env['aroundOp']; beforeOps?: (env: Env) => Promise<void>; afterOps?: (env: Env) => Promise<void> } = {}): Promise<void> {
  const where = `[${owner.id}#${flow.name} · ${ctx.device}]`;
  const env = makeEnv(page, adapter, ctx, all.features, all.journeys, hooks.aroundOp);
  // a flow runs in its own state, else its feature's default state (the session and setup the feature's tests run in)
  const name = flow.state ?? 'default';
  const state: StateSpec = owner.states?.[name] ?? {};
  if (flow.state && !owner.states?.[flow.state]) throw new Error(`${where} unknown state "${flow.state}"`);
  try {
    try {
      await adapter.signIn(page, flow.session ?? state.session, ctx);
      await adapter.setState(page, state, ctx);
    } catch (e) {
      throw fail(where, 'applying state', e);
    }
    const ops = flow.ops.filter((o) => applies(o, ctx.device));
    await hooks.beforeOps?.(env);
    for (const [i, op] of ops.entries()) {
      try {
        await runOp(env, op);
        await hooks.afterOp?.(i, op);
      } catch (e) {
        throw fail(where, `op ${i + 1}/${ops.length} ${describe(op)}`, e);
      }
    }
    await hooks.afterOps?.(env);
  } finally {
    try {
      await teardown(env);
      for (const op of (flow.cleanup ?? []).filter((o) => applies(o, ctx.device))) await runOp({ ...env, undo: [] }, op).catch(() => undefined);
    } finally {
      await resetState(page, adapter, ctx);
    }
  }
}

/** Puts the app back to its defaults (the adapter's setState with an empty spec). Never throws. */
export async function resetState(page: Page, adapter: Adapter, ctx: RunContext): Promise<void> {
  await adapter.setState(page, {}, ctx).catch(() => undefined);
}
