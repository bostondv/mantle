import type { Page } from '@playwright/test';
import { BUDGETS } from '../budgets.ts';
import { probeReset, probeSnapshot, settle, tap, type Probe, type Recorder } from '../fixtures.ts';

/** Records tap->response and tap->next frame for an action. `until` is the in-page predicate for "the response is on screen". */
export async function measureTap(q: Recorder, page: Page, journey: string, step: string, action: () => Promise<unknown>, until: string, note?: string) {
  const t = await tap(page, action, until);
  const budget = q.profile === 'frame' ? BUDGETS.frameTapToFeedbackMs : BUDGETS.tapToFeedbackMs;
  q.check(journey, step, 'tap → response on screen', t.toResult ?? 8000, budget, { note: t.toResult == null ? 'response never appeared' : note });
  q.check(journey, step, 'tap → next frame', t.toPaint, BUDGETS.tapToFeedbackMs, { note: 'main thread free after the tap' });
  return t;
}

/** Records how long until the expected element is on screen and nothing is loading or animating. */
export async function measureSettle(q: Recorder, page: Page, journey: string, step: string, action: () => Promise<unknown>, expectedCss: string, budget = BUDGETS.settleMs, note?: string, tolerance = budget === BUDGETS.settleMs ? BUDGETS.settleToleranceMs : 0) {
  const ms = await settle(page, action, expectedCss);
  q.check(journey, step, 'settled', Number.isFinite(ms) ? ms : 10000, budget + tolerance, { note: `${note ?? ''}${tolerance ? ` (${budget} ms + ${tolerance / 20} frames)` : ''}`.trim() || undefined });
  return ms;
}

/** Starts a journey's CLS / long-task / frame-gap window. */
export const beginWindow = (page: Page) => probeReset(page);

/** Ends the window: records layout shift, longest task and longest frame gap over everything since beginWindow. */
export async function endWindow(q: Recorder, page: Page, journey: string, step = 'whole journey') {
  return checkWindow(q, journey, step, [await probeSnapshot(page)]);
}

/**
 * Checks CLS, longest task and longest frame gap for one or several samples of the same window. With several samples each
 * metric is the MEDIAN, so one slow frame in one sample (a background task, a GC pause) cannot fail the gate while a metric
 * that is really over budget still does. Budgets are the same either way.
 */
export function checkWindow(q: Recorder, journey: string, step: string, samples: Probe[]) {
  const med = (f: (s: Probe) => number) => {
    const xs = samples.map(f).sort((a, b) => a - b);
    return xs.length % 2 ? xs[(xs.length - 1) / 2]! : (xs[xs.length / 2 - 1]! + xs[xs.length / 2]!) / 2;
  };
  const s = samples.reduce((worst, x) => (x.cls > worst.cls ? x : worst), samples[0]!);
  const n = samples.length > 1 ? ` (median of ${samples.length}: ${samples.map((x) => Math.round(x.maxFrameGap)).join('/')} ms)` : '';
  const where = s.clsKind === 'layout-shift' ? s.topShifts.map((x) => `${x.where} ${x.v.toFixed(3)}`).join('; ') : s.proxyShifts.map((x) => `${x.where} ${x.v.toFixed(3)}`).join('; ');
  const cls = med((x) => x.cls);
  q.check(journey, step, 'CLS', cls, BUDGETS.cls, { unit: '', note: cls > 0 ? `${s.clsKind === 'proxy' ? 'WebKit proxy: ' : ''}${where}`.trim() : s.clsKind === 'proxy' ? 'WebKit proxy' : undefined });
  if (s.hasLongTaskApi) q.check(journey, step, 'longest task', med((x) => x.longTask), BUDGETS.longTaskMs, { note: s.longTaskCount ? `${s.longTaskCount} long task(s)` : undefined });
  q.check(journey, step, 'longest frame gap', med((x) => x.maxFrameGap), BUDGETS.frameGapMs, { note: `${s.hasLongTaskApi ? '' : 'WebKit: no longtask API, frame gap stands in'}${n}`.trim() || undefined });
  if (s.slowEvents.length) q.info(journey, step, 'slow input events', s.slowEvents.map((e) => `${e.name} ${Math.round(e.d)}ms`).join(', '));
  return s;
}
