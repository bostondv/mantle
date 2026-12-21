import type { Page } from '@playwright/test';
import { interpolate, type Env, type Op } from 'featuremap';
import { BUDGETS, THROTTLE, type Profile } from '../budgets.ts';
import { waitUsable, probeSnapshot, type Recorder } from '../fixtures.ts';
import { beginWindow, endWindow, measureSettle, measureTap } from './steps.ts';
import type { CDPSession } from '@playwright/test';

/**
 * The quality harness's reading of the feature map's `perf` annotations on ops (types: packages/featuremap Perf). A flow's ops run as
 * usual; an op carrying `perf` is timed or judged here and its rows go to the recorder. Kinds:
 *
 *   tap       time from the op (a click / Enter) to the frame showing `until` (structured, see untilExpression); budget tapToFeedbackMs
 *   settle    time until `expect` (css) is on screen, nothing loading or animating; `budget` is a BUDGETS name or ms, `tolerance` ms
 *   usable    time from a goto/reload until the app is usable; `cold: true` applies Slow 4G on the throttled phone profile; `paints: true` adds FCP/LCP
 *   bool      the op (usually a check) either holds (row 1) or not (row 0, never throws); `hard: true | false | 'chromium'`
 *   try       run the op, ignore a failure (an op that may legitimately fail, like a reload with no network)
 *   mark      remember the time after the op under `name`;  elapsed: after the op, time since mark `since` against `budget`/`budgetMs`
 *   window-begin / window-end   start / end a window of layout shift, long tasks and frame gaps around ops
 *   info      after the op, record `value` ('elapsed' since a mark | text) as an information row
 */
export interface UntilSpec {
  text?: string;
  notText?: string;
  path?: string;
  pathStarts?: string;
  /** a css selector matches something */
  exists?: string;
  dialogClosed?: boolean;
  /** more ticked checkboxes than before the op */
  checkedMore?: boolean;
  /** main shows content or a skeleton, never blank */
  skeletonOrContent?: boolean;
  /** the open sheet's save button shows work (closed, or busy) */
  saving?: boolean;
  anyOf?: UntilSpec[];
  allOf?: UntilSpec[];
}

export function untilExpression(u: UntilSpec, vars: Record<string, unknown>, checkedBefore: number): string {
  const parts: string[] = [];
  const i = (s: string) => JSON.stringify(interpolate(s, vars));
  if (u.text !== undefined) parts.push(`document.body.innerText.includes(${i(u.text)})`);
  if (u.notText !== undefined) parts.push(`!document.body.innerText.includes(${i(u.notText)})`);
  if (u.path !== undefined) parts.push(`location.pathname === ${i(u.path)}`);
  if (u.pathStarts !== undefined) parts.push(`location.pathname.startsWith(${i(u.pathStarts)})`);
  if (u.exists !== undefined) parts.push(`!!document.querySelector(${i(u.exists)})`);
  if (u.dialogClosed) parts.push(`!document.querySelector('dialog[open]')`);
  if (u.checkedMore) parts.push(`document.querySelectorAll('[role=checkbox][aria-checked=true]').length > ${checkedBefore}`);
  if (u.skeletonOrContent) parts.push(`(!!document.querySelector('main .fd-skel, main [aria-busy="true"]') || (document.getElementById('main').innerText || '').trim().length > 20)`);
  if (u.saving)
    parts.push(
      `(!document.querySelector('dialog[open]') || Array.from(document.querySelectorAll('dialog[open] footer button')).some(b => (b.disabled && (b.querySelector('.fd-spinner') || b.getAttribute('aria-busy') === 'true')) || /saving/i.test(b.textContent || '')))`,
    );
  const all = (u.allOf ?? []).map((x) => untilExpression(x, vars, checkedBefore));
  const any = (u.anyOf ?? []).map((x) => untilExpression(x, vars, checkedBefore));
  let expr = parts.join(' && ');
  if (all.length) expr = [expr, ...all].filter(Boolean).join(' && ');
  if (any.length) expr = [expr, `(${any.join(' || ')})`].filter(Boolean).join(' && ');
  return expr || 'true';
}

const budgetOf = (b: unknown, fallback: number): number => (typeof b === 'number' ? b : typeof b === 'string' && b in BUDGETS ? (BUDGETS as Record<string, number>)[b]! : fallback);
const bool = (b: boolean) => (b ? 1 : 0);

export interface PerfContext {
  q: Recorder;
  profile: Profile;
  cdp: CDPSession | null;
  /** the row label of this flow, e.g. "J2 List item (lists.add-item)" */
  journey: string;
}

export function aroundOp(pc: PerfContext): NonNullable<Env['aroundOp']> {
  const marks = new Map<string, number>();
  return async (op: Op, exec: () => Promise<void>, env: Env) => {
    const p = op.perf!;
    const { q, journey: J } = pc;
    const page: Page = env.page;
    const step = p.step ?? 'step';
    const hard = (h: unknown, dflt = true) => (h === 'chromium' ? q.engine === 'chromium' : (h as boolean | undefined) ?? dflt);
    const note = (n?: unknown) => (typeof n === 'string' ? interpolate(n, env.vars) : undefined);
    switch (p.kind) {
      case 'tap': {
        const before = await page.locator('[role=checkbox][aria-checked=true]').count().catch(() => 0);
        const until = untilExpression((p.until ?? {}) as UntilSpec, env.vars, before);
        await measureTap(q, page, J, step, exec, until, note(p.note));
        return;
      }
      case 'settle': {
        const budget = budgetOf(p.budget, BUDGETS.settleMs);
        const tolerance = typeof p.tolerance === 'number' ? p.tolerance : budget === BUDGETS.settleMs ? BUDGETS.settleToleranceMs : 0;
        await measureSettle(q, page, J, step, exec, String(p.expect), budget, note(p.note), tolerance);
        return;
      }
      case 'usable': {
        const cold = !!p.cold && pc.cdp && pc.profile === 'phone-throttled';
        if (cold) await pc.cdp!.send('Network.emulateNetworkConditions', THROTTLE.slow4g);
        await exec();
        const usable = await waitUsable(page);
        const where = pc.profile === 'phone-throttled' ? 'Slow 4G + CPU 4x, empty cache' : pc.profile === 'frame' ? 'CPU 4x, LAN' : 'WebKit, unthrottled';
        q.check(J, step, String(p.metric ?? 'navigation → usable'), usable, budgetOf(p.budget, BUDGETS.coldStartMs), { note: p.cold ? where : note(p.note) });
        if (p.paints) {
          const s = await probeSnapshot(page);
          if (s.paints['first-contentful-paint']) q.info(J, step, 'first contentful paint', s.paints['first-contentful-paint'], 'ms');
          if (s.lcp) q.info(J, step, 'largest contentful paint', s.lcp, 'ms');
        }
        if (cold) await pc.cdp!.send('Network.emulateNetworkConditions', { offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0 });
        return;
      }
      case 'bool': {
        let ok = true;
        let why: string | undefined;
        try {
          await exec();
        } catch (e) {
          ok = false;
          why = e instanceof Error ? e.message.split('\n')[0] : String(e);
        }
        q.check(J, step, String(p.metric ?? step), bool(ok), 1, { op: '>=', unit: '', hard: hard(p.hard), note: ok ? note(p.note) : (note(p.noteFail) ?? why) });
        return;
      }
      case 'try':
        await exec().catch(() => undefined);
        return;
      case 'mark':
        await exec();
        marks.set(String(p.name), Date.now());
        return;
      case 'elapsed': {
        // an op that fails or times out counts as "never": 99999 ms, over any budget
        let failed = false;
        await exec().catch(() => {
          failed = true;
        });
        const ms = failed ? 99999 : Date.now() - (marks.get(String(p.since)) ?? Date.now());
        if (p.budget !== undefined || p.budgetMs !== undefined) {
          const b = budgetOf(p.budget, 0) + (typeof p.plus === 'string' ? budgetOf(p.plus, 0) : 0) + (typeof p.budgetMs === 'number' ? p.budgetMs : 0);
          q.check(J, step, String(p.metric ?? step), ms, b, { note: note(p.note) });
        } else q.info(J, step, String(p.metric ?? step), ms, 'ms', note(p.note));
        return;
      }
      case 'window-begin':
        await exec();
        await beginWindow(page);
        return;
      case 'window-end':
        await exec();
        await endWindow(q, page, J, step);
        return;
      case 'usable-info': {
        await exec();
        await waitUsable(page);
        const s = await probeSnapshot(page);
        q.check(J, step, String(p.metric), s.rendered, budgetOf(p.budget, BUDGETS.firstRenderSlowApiMs), { note: s.rendered > BUDGETS.slowNetworkDelayMs ? 'nothing rendered until the boot requests returned (blank screen)' : undefined });
        q.info(J, step, 'usable', s.usable, 'ms');
        return;
      }
      default:
        throw new Error(`unknown perf kind "${p.kind}" on ${JSON.stringify(op).slice(0, 80)}`);
    }
  };
}
