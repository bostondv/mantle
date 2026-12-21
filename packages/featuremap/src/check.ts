import fs from 'node:fs';
import path from 'node:path';
import { matchesAny } from './glob.ts';
import { projectFiles } from './select.ts';
import { CHECK_KEYS, STEP_KEYS, isCheck } from './run.ts';
import type { Adapter, Feature, Flow, Journey, Op } from './types.ts';

const ID = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/;
const kindOf = (x: object, keys: string[]) => keys.filter((k) => k in x);
/** checks that only say "it is on screen": a feature needs more than these (or a flow) */
const PRESENCE = new Set(['visible', 'text', 'url']);
const checkKind = (c: object) => Object.keys(c).find((k) => CHECK_KEYS.includes(k)) ?? '';

export interface CheckResult {
  problems: string[];
  /** features still tagged 'todo' (stubs) */
  todo: string[];
  /** every @feat tag found in hand-written specs */
  specTags: Array<{ file: string; id: string }>;
}

/** Hand-written tests' feature tags: `@feat:<id>` anywhere in the spec files the adapter names. */
export function specFeatureTags(adapter: Adapter, files = projectFiles(adapter.rootDir, adapter.extraRootDirs)): Array<{ file: string; id: string }> {
  const out: Array<{ file: string; id: string }> = [];
  for (const file of files.filter((f) => adapter.specGlobs && matchesAny(adapter.specGlobs, f))) {
    let text = '';
    for (const dir of [adapter.rootDir, ...(adapter.extraRootDirs ?? [])]) {
      try {
        text = fs.readFileSync(path.join(dir, file), 'utf8');
        break;
      } catch {
        // not in this root
      }
    }
    if (!text) continue;
    for (const m of text.matchAll(/@feat:([A-Za-z0-9._*-]+)/g)) out.push({ file, id: m[1]!.replace(/[.]+$/, '') });
  }
  return out;
}

/** Everything `featuremap check` verifies. Pure apart from reading files. */
export function checkMap(features: Feature[], adapter: Adapter, journeys: Journey[] = []): CheckResult {
  const problems: string[] = [];
  const ids = new Set<string>();
  const files = projectFiles(adapter.rootDir, adapter.extraRootDirs);

  for (const f of features) {
    const at = `feature "${f.id}"`;
    if (!ID.test(f.id)) problems.push(`${at}: id must be lower-case words joined by "-", levels by "." (e.g. meals.add-menu)`);
    if (ids.has(f.id)) problems.push(`${at}: duplicate id`);
    ids.add(f.id);
  }
  const routes = adapter.routes();
  const sheets = adapter.sheets();
  const coveredRoutes = new Set<string>();
  const coveredSheets = new Set<string>();

  for (const f of features) {
    const at = `feature "${f.id}"`;
    if (f.id.includes('.') && !ids.has(f.id.slice(0, f.id.lastIndexOf('.')))) problems.push(`${at}: parent "${f.id.slice(0, f.id.lastIndexOf('.'))}" does not exist`);
    if (!f.title?.trim()) problems.push(`${at}: title is empty`);
    if (!f.description?.trim()) problems.push(`${at}: description is empty`);
    if (!Object.keys(f.states ?? {}).length) problems.push(`${at}: needs at least one state`);
    else if (!f.states.default) problems.push(`${at}: needs a "default" state`);
    const nChecks = f.checks.length + Object.values(f.states ?? {}).reduce((n, s) => n + (s.checks?.length ?? 0), 0);
    if (!nChecks) problems.push(`${at}: needs at least one check`);
    const stateChecks = Object.values(f.states ?? {}).flatMap((st) => st.checks ?? []);
    if (!(f.flows?.length) && ![...f.checks, ...stateChecks].some((c) => !PRESENCE.has(checkKind(c)))) problems.push(`${at}: needs a flow, or a check beyond presence (visible/text/url only says it is on screen)`);
    if (f.tags?.includes('todo')) problems.push(`${at}: is a stub (tag "todo"): describe it fully`);
    const seenFlows = new Set<string>();
    for (const fl of f.flows ?? []) {
      if (seenFlows.has(fl.name)) problems.push(`${at}: duplicate flow "${fl.name}"`);
      seenFlows.add(fl.name);
      problems.push(...checkFlow(`${at} flow "${fl.name}"`, fl, f, features, journeys, adapter));
    }
    if (!f.reach.length || !('goto' in f.reach[0]!)) problems.push(`${at}: reach must start with a goto step`);
    for (const l of [...(f.layouts ?? []), ...Object.values(f.states ?? {}).flatMap((s) => s.layouts ?? [])]) if (!adapter.devices.includes(l)) problems.push(`${at}: layout "${l}" is not a device (${adapter.devices.join(', ')})`);
    const steps = [...f.reach, ...Object.values(f.states ?? {}).flatMap((s) => s.reach ?? [])];
    for (const s of steps) if (kindOf(s, STEP_KEYS).length !== 1) problems.push(`${at}: step ${JSON.stringify(s)} must have exactly one of ${STEP_KEYS.join(', ')}`);
    const checks = [...f.checks, ...Object.values(f.states ?? {}).flatMap((s) => s.checks ?? [])];
    for (const c of checks) if (kindOf(c, CHECK_KEYS).length !== 1) problems.push(`${at}: check ${JSON.stringify(c)} must have exactly one of ${CHECK_KEYS.join(', ')}`);
    for (const [name, st] of Object.entries(f.states ?? {})) {
      const why = adapter.validateState?.(st);
      if (why) problems.push(`${at} state "${name}": ${why}`);
      // a state with no test of its own must still do something: be scanned, or set up a flow
      const scanned = st.scan ?? name === 'default';
      const used = (f.flows ?? []).some((fl) => (fl.state ?? 'default') === name);
      if (st.functional === false && !scanned && !used) problems.push(`${at} state "${name}": functional: false, but it is neither scanned nor used by a flow`);
    }
    for (const r of f.routes) {
      if (!routes.includes(r)) problems.push(`${at}: route "${r}" is not a route of the app (adapter.routes(): stale or misspelled)`);
      coveredRoutes.add(r);
    }
    for (const s of f.sheets ?? []) {
      if (!sheets.includes(s)) problems.push(`${at}: sheet "${s}" is not a sheet of the app (adapter.sheets())`);
      coveredSheets.add(s);
    }
    if (!f.owns.length) problems.push(`${at}: owns is empty`);
    for (const g of f.owns) if (!files.some((file) => matchesAny([g], file))) problems.push(`${at}: owns "${g}" matches no file`);
  }
  for (const r of routes) if (!coveredRoutes.has(r)) problems.push(`route ${r} is in no feature: add it to a feature's routes (or add a feature)`);
  for (const s of sheets) if (!coveredSheets.has(s)) problems.push(`sheet "${s}" is in no feature: add it to a feature's sheets (or add a feature)`);

  const jids = new Set<string>();
  for (const j of journeys) {
    if (jids.has(j.id)) problems.push(`journey "${j.id}": duplicate id`);
    jids.add(j.id);
    if (!ID.test(j.id)) problems.push(`journey "${j.id}": id must be lower-case words joined by "-"`);
    problems.push(...checkFlow(`journey "${j.id}"`, j, undefined, features, journeys, adapter));
  }

  const specTags = specFeatureTags(adapter, files);
  for (const t of specTags) if (!ids.has(t.id)) problems.push(`${t.file}: tag @feat:${t.id} is not a feature id`);

  return { problems, todo: features.filter((f) => f.tags?.includes('todo')).map((f) => f.id), specTags };
}

/** Walks ops (including repeat/on/undo bodies). */
function walkOps(ops: Op[], visit: (op: Op, x: Record<string, unknown>) => void): void {
  for (const op of ops) {
    const x = op as unknown as Record<string, unknown>;
    visit(op, x);
    const nested = (x.repeat as { ops?: Op[] } | undefined)?.ops ?? (x.on as { ops?: Op[] } | undefined)?.ops;
    if (nested) walkOps(nested, visit);
    if (Array.isArray(x.undo)) walkOps(x.undo as Op[], visit);
  }
}

const VAR = /\{([A-Za-z_][\w.]*)(?:[+-]\d+d?)?\}/g;
const strings = (x: unknown, out: string[] = []): string[] => {
  if (typeof x === 'string') out.push(x);
  else if (Array.isArray(x)) x.forEach((i) => strings(i, out));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k !== "ops" && k !== "undo") strings(v, out);
  return out;
};

/** Static checks of a flow: valid ops, refs resolve, adapter actions exist, a flow asserts something, variables are defined. */
function checkFlow(at: string, flow: Flow, owner: Feature | undefined, features: Feature[], journeys: Journey[], adapter: Adapter): string[] {
  const problems: string[] = [];
  if (!flow.name?.trim()) problems.push(`${at}: needs a name`);
  if (!flow.ops?.length) return [...problems, `${at}: has no ops`];
  if (flow.state && owner && !owner.states[flow.state]) problems.push(`${at}: unknown state "${flow.state}"`);
  for (const l of flow.layouts ?? []) if (!adapter.devices.includes(l)) problems.push(`${at}: layout "${l}" is not a device`);
  let checks = 0;
  const defined = new Set<string>(['tag', 'device', ...Object.keys(adapter.vars?.(adapter.devices[0]!) ?? {})]);
  const define = (ops: Op[]) =>
    walkOps(ops, (_op, x) => {
      for (const k of ['api', 'read', 'measure', 'do', 'open']) {
        const as = (x[k] as { as?: string } | undefined)?.as;
        if (as) defined.add(as);
      }
      const rep = x.repeat as { as?: string } | undefined;
      if (rep?.as) defined.add(rep.as);
    });
  define(flow.ops);
  define(flow.cleanup ?? []);
  const bad = new Set<string>();
  const scan = (op: Op) => {
    for (const str of strings(op)) for (const m of str.matchAll(VAR)) if (!defined.has(m[1]!.split('.')[0]!)) bad.add(m[1]!);
  };
  walkOps([...flow.ops, ...(flow.cleanup ?? [])], (op) => scan(op));
  walkOps(flow.ops, (op, x) => {
    const isChk = isCheck(op);
    const opKeys = new Set([...kindOf(op, STEP_KEYS), ...kindOf(op, CHECK_KEYS)]);
    if (opKeys.size !== 1) problems.push(`${at}: op ${JSON.stringify(op).slice(0, 90)} must have exactly one op key (has ${[...opKeys].join(', ') || 'none'})`);
    if (isChk) checks++;
    if (typeof x.flow === 'string') {
      const [fid, name] = x.flow.split('#');
      const fl = features.find((f) => f.id === fid)?.flows?.find((f) => f.name === name) ?? journeys.find((j) => j.id === fid && j.name === name);
      if (!fl) problems.push(`${at}: { flow: "${x.flow}" } names no flow`);
      else define(fl.ops);
    }
    if (typeof x.reach === 'string') {
      const f = features.find((f) => f.id === x.reach);
      if (!f) problems.push(`${at}: { reach: "${x.reach}" } names no feature`);
      else define(f.reach);
    }
    const d = x.do as { name?: string } | undefined;
    if (d && !(d.name && adapter.actions?.[d.name])) problems.push(`${at}: adapter has no action "${d.name}"`);
  });
  if (!checks && !flow.ops.some((o) => 'flow' in o)) problems.push(`${at}: asserts nothing (no check op): a flow must check what it does`);
  if (bad.size) problems.push(`${at}: undefined variable(s) ${[...bad].map((b) => `{${b}}`).join(', ')}`);
  return problems;
}
