#!/usr/bin/env -S npx tsx
/**
 * featuremap CLI (run with tsx):
 *   featuremap list  [--feature <ids>] [--changed] [--json]
 *   featuremap check
 *   featuremap shot  <ids> [--state s,..] [--device d,..] [--out dir] [--url http://localhost:5173] [--steps]
 *   featuremap select [--feature <ids>] [--changed]     prints the selected ids, one per line (for wrappers)
 * Options: --config <file> (default $FEATUREMAP_CONFIG or ./featuremap.config.ts): a module whose default export is { adapter, features }.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkMap } from './check.ts';
import { changedFiles, matchId, select, selectChanged, splitPatterns, unmatchedPatterns } from './select.ts';
import { shoot } from './shot.ts';
import type { Config } from './types.ts';

const argv = process.argv.slice(2);
const cmd = argv.shift();
const flags = new Map<string, string | true>();
const rest: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (a.startsWith('--')) {
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--') && !['--changed', '--json', '--steps'].includes(a)) (flags.set(a.slice(2), next), i++);
    else flags.set(a.slice(2), true);
  } else rest.push(a);
}
const flag = (n: string) => (typeof flags.get(n) === 'string' ? (flags.get(n) as string) : undefined);

function die(msg: string): never {
  console.error(msg);
  process.exit(2);
}

async function load(): Promise<Config> {
  const file = path.resolve(flag('config') ?? process.env.FEATUREMAP_CONFIG ?? 'featuremap.config.ts');
  const mod = (await import(pathToFileURL(file).href)) as { default?: Config };
  if (!mod.default?.adapter || !mod.default.features) die(`${file} must default-export { adapter, features } (use defineConfig)`);
  return mod.default;
}

const usage = () => die('usage: featuremap list|check|shot|select [options]  (see packages/featuremap/README.md)');

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help') return usage();
  const config = await load();
  const { adapter, features, journeys = [] } = config;
  const patterns = splitPatterns([flag('feature') ?? '', ...(cmd === 'shot' ? rest : [])].filter(Boolean));
  const bad = unmatchedPatterns(features, patterns);
  if (bad.length) die(`no feature matches: ${bad.join(', ')}  (try: featuremap list)`);

  const choose = () => {
    let note = '';
    let files: string[] | undefined;
    if (flags.has('changed')) {
      files = changedFiles(adapter.rootDir, adapter.extraRootDirs);
      const sel = selectChanged(features, files, adapter.sharedGlobs);
      note = sel.all ? `shared code changed (${sel.shared.slice(0, 3).join(', ')}${sel.shared.length > 3 ? ', …' : ''}): all features` : `${files.length} changed file(s) -> ${sel.features.length} feature(s)`;
    }
    return { chosen: select(features, patterns, { changedFiles: files, sharedGlobs: adapter.sharedGlobs }), note };
  };

  if (cmd === 'select') {
    const { chosen, note } = choose();
    if (note) console.error(note);
    for (const f of chosen) console.log(f.id);
    return;
  }

  if (cmd === 'list') {
    const { chosen, note } = choose();
    if (flags.has('json')) return console.log(JSON.stringify(chosen, null, 2));
    if (note) console.log(note);
    const w = Math.max(4, ...chosen.map((f) => f.id.length));
    for (const f of chosen) {
      const bits = [`states: ${Object.keys(f.states).join(', ')}`, f.flows?.length ? `flows: ${f.flows.length}` : '', f.layouts ? `on: ${f.layouts.join(', ')}` : '', f.tags?.length ? `[${f.tags.join(', ')}]` : ''].filter(Boolean);
      console.log(`${f.id.padEnd(w)}  ${f.title}  (${bits.join('; ')})`);
    }
    console.log(`\n${chosen.length} of ${features.length} feature(s)`);
    return;
  }

  if (cmd === 'check') {
    const { problems: base, todo, specTags } = checkMap(features, adapter, journeys);
    const problems = [...base, ...(config.lint?.() ?? [])];
    if (problems.length) {
      console.error(`featuremap check: ${problems.length} problem(s)\n` + problems.map((p) => `  - ${p}`).join('\n'));
      process.exit(1);
    }
    console.log(`featuremap ok: ${features.length} features (${features.reduce((n, f) => n + Object.keys(f.states).length + (f.flows?.length ?? 0), 0)} generated tests + ${journeys.length} journeys) cover ${adapter.routes().length} routes and ${adapter.sheets().length} sheets; ${specTags.length} @feat tag(s) in hand-written specs${todo.length ? `; ${todo.length} stub(s) still todo: ${todo.join(', ')}` : ''}`);
    return;
  }

  if (cmd === 'shot') {
    if (!patterns.length) die('shot needs feature ids: featuremap shot meals.add-menu [--state s] [--device phone]');
    const chosen = features.filter((f) => patterns.some((p) => matchId(p, f.id)));
    const split = (n: string) => flag(n)?.split(',').filter(Boolean);
    const badDev = (split('device') ?? []).filter((d) => !adapter.devices.includes(d));
    if (badDev.length) die(`unknown device: ${badDev.join(', ')} (devices: ${adapter.devices.join(', ')})`);
    const files = await shoot(adapter, chosen, {
      out: path.resolve(flag('out') ?? 'test-results/featuremap'),
      baseURL: flag('url') ?? adapter.defaultURL(),
      states: split('state'),
      devices: split('device'),
      steps: flags.has('steps'),
    });
    console.log(`\n${files.length} screenshot(s)`);
    return;
  }
  usage();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack ?? e.message : e);
  process.exit(1);
});
