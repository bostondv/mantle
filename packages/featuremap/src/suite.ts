import type { Page, TestInfo, TestType } from '@playwright/test';
import { runFeature, runFlow, resetState } from './run.ts';
import { select, splitPatterns } from './select.ts';
import type { Adapter, Feature, Flow, Journey, Op } from './types.ts';

/**
 * The features this process was asked to run: FEATURE_IDS (exact ids, set by the wrapper script once it has resolved a selection),
 * else FEATURES (comma-separated id patterns, see select()) and/or FEATURES_CHANGED=1 plus FEATURES_CHANGED_FILES (newline separated).
 * Nothing set = all.
 */
export function selectedFromEnv(features: Feature[], adapter: Adapter, env: NodeJS.ProcessEnv = process.env): Feature[] {
  if (env.FEATURE_IDS !== undefined) {
    const ids = new Set(splitPatterns(env.FEATURE_IDS));
    return features.filter((f) => ids.has(f.id));
  }
  const patterns = splitPatterns(env.FEATURES);
  const changed = env.FEATURES_CHANGED === '1' ? (env.FEATURES_CHANGED_FILES ?? '').split('\n').filter(Boolean) : undefined;
  return select(features, patterns, { changedFiles: changed, sharedGlobs: adapter.sharedGlobs });
}

/** Feature ids a list of ops refers to ({ flow: 'a.b#name' }, { reach: 'a.b' }), including inside repeat/on. */
export function referencedFeatures(ops: Op[]): string[] {
  const out = new Set<string>();
  const walk = (o: Op[]) => {
    for (const op of o) {
      const x = op as unknown as Record<string, unknown>;
      if (typeof x.flow === 'string') out.add(x.flow.split('#')[0]!);
      if (typeof x.reach === 'string') out.add(x.reach);
      const nested = (x.repeat as { ops?: Op[] } | undefined)?.ops ?? (x.on as { ops?: Op[] } | undefined)?.ops;
      if (nested) walk(nested);
      if (Array.isArray(x.undo)) walk(x.undo as Op[]);
    }
  };
  walk(ops);
  return [...out];
}

/** Journeys whose composed features include a selected one (or all journeys when every feature is selected). */
export function journeysFor(journeys: Journey[], chosen: Feature[], all: Feature[]): Journey[] {
  if (chosen.length === all.length) return journeys;
  const ids = new Set(chosen.map((f) => f.id));
  return journeys.filter((j) => referencedFeatures(j.ops).some((r) => ids.has(r)));
}

type AnyTest = TestType<any, any>;

/** `@only:<device>` for a test limited to one device, so a project can run just what no other project covers. */
const onlyTags = (...layouts: Array<string[] | undefined>): string[] => layouts.filter((l) => l?.length === 1).map((l) => `@only:${l![0]}`);

/**
 * Declares, in the calling spec file: one test per selected feature x state (reach + checks), one per flow (`<id> › <flow>`), and one per
 * journey. Tagged @feat:<id> (journeys: @journey:<id> and the @feat of every feature they compose) plus the feature's tags.
 * Playwright projects must be named after the adapter's devices; something limited to other layouts is skipped on that project.
 * Pass the project's own `test` (so its fixtures, such as page-error watching, apply).
 */
export function featureSuite(opts: { test: AnyTest; features: Feature[]; journeys?: Journey[]; adapter: Adapter; title?: string }): void {
  const { test, adapter } = opts;
  const journeys = opts.journeys ?? [];
  const chosen = selectedFromEnv(opts.features, adapter);
  const all = { features: opts.features, journeys };
  const device = (testInfo: TestInfo) => {
    const d = testInfo.project.name;
    if (!adapter.devices.includes(d)) throw new Error(`Playwright project "${d}" is not a ${adapter.name} device (${adapter.devices.join(', ')}): name projects after the adapter's devices`);
    return d;
  };
  const ctxOf = (testInfo: TestInfo, d: string) => ({ baseURL: (testInfo.project.use.baseURL as string | undefined) ?? adapter.defaultURL(), device: d });

  // `@smoke`: the first test of each top-level area that every device can run
  const smoked = new Set<string>();
  const smoke = (id: string, only: string[]): string[] => {
    const area = id.split('.')[0]!;
    if (only.length || smoked.has(area)) return [];
    smoked.add(area);
    return ['@smoke'];
  };

  test.describe(opts.title ?? 'Feature map', () => {
    const allStates = process.env.FEATUREMAP_ALL_STATES === '1';
    for (const f of chosen) {
      const functionalFlows = (f.flows ?? []).filter((x) => !x.perf);
      for (const [stateName, state] of Object.entries(f.states)) {
        // a setup-only or scan-only state: its checks live in flows
        if (state.functional === false) continue;
        // default state is redundant when the feature already has functional flows (unless FEATUREMAP_ALL_STATES=1)
        if (stateName === 'default' && functionalFlows.length >= 1 && !allStates) continue;
        const only = onlyTags(f.layouts, state.layouts);
        const tags = [`@feat:${f.id}`, ...(f.tags ?? []).map((t) => `@${t}`), ...only, ...smoke(f.id, only)];
        test(`${f.id} · ${stateName}`, { tag: tags }, async ({ page }: { page: Page }, testInfo: TestInfo) => {
          const d = device(testInfo);
          test.skip(!!f.layouts && !f.layouts.includes(d), `${f.id} is not on ${d}`);
          test.skip(!!state.layouts && !state.layouts.includes(d), `${f.id} · ${stateName} is not on ${d}`);
          const ctx = ctxOf(testInfo, d);
          try {
            await runFeature(page, adapter, f, stateName, ctx, {}, all);
          } finally {
            await resetState(page, adapter, ctx);
          }
        });
      }
      // quality flows (`perf`) belong to the quality harness
      for (const flow of functionalFlows) {
        const only = onlyTags(f.layouts, flow.layouts);
        declareFlow(test, adapter, all, f, flow, [`@feat:${f.id}`, ...(f.tags ?? []).map((t) => `@${t}`), ...(flow.tags ?? []).map((t) => `@${t}`), ...only, ...smoke(f.id, only)], `${f.id} › ${flow.name}`, device, ctxOf);
      }
    }
    for (const j of journeysFor(journeys, chosen, opts.features)) {
      const tags = [`@journey:${j.id}`, ...referencedFeatures(j.ops).map((id) => `@feat:${id}`), ...(j.tags ?? []).map((t) => `@${t}`)];
      declareFlow(test, adapter, all, { id: j.id }, j, tags, `journey ${j.id} › ${j.name}`, device, ctxOf);
    }
  });
}

function declareFlow(
  test: AnyTest,
  adapter: Adapter,
  all: { features: Feature[]; journeys: Journey[] },
  owner: { id: string; states?: Feature['states']; layouts?: string[] },
  flow: Flow,
  tags: string[],
  title: string,
  device: (t: TestInfo) => string,
  ctxOf: (t: TestInfo, d: string) => { baseURL: string; device: string },
) {
  test(title, { tag: tags }, async ({ page }: { page: Page }, testInfo: TestInfo) => {
    const d = device(testInfo);
    test.skip(!!owner.layouts && !owner.layouts.includes(d), `${owner.id} is not on ${d}`);
    test.skip(!!flow.layouts && !flow.layouts.includes(d), `${title} is not on ${d}`);
    if (flow.timeout) test.setTimeout(flow.timeout);
    await runFlow(page, adapter, owner, flow, ctxOf(testInfo, d), all);
  });
}
