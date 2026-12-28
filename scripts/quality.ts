/**
 * npm run quality [-- <flags>]: the quality harness (e2e/quality), driven by the feature map; optionally narrowed by feature.
 *
 *   npm run quality                         every feature's scans and every quality flow, on all profiles
 *   npm run quality -- --feature lists      only features `lists` and `lists.*` (scans of their surfaces + their journeys/resilience flows)
 *   npm run quality -- --feature 'meals.add-*,recipes'
 *   npm run quality -- --changed            features owning the files changed since origin/main (and the working tree); shared code = all
 *   anything else goes to Playwright (--project phone, --grep J2, ...). QUALITY_PROJECTS=phone,frame also narrows the profiles.
 *   QUALITY_MODE=all|scans|perf|nontimed|timed narrows which suites run (default: all).
 *   QUALITY_PERF=auto (what verify sets) leaves the timed journeys out when nothing changed since the last deploy can affect speed.
 *
 * In default/scans mode (without --project/--grep/--list or QUALITY_REUSE=1), non-timed layout scans & resilience checks run
 * in parallel across `phone` and `frame` on separate ports/state dirs, and timed perf journeys (J1-J8, R1) run serially afterward
 * with workers: 1 on a quiet CPU.
 * Selection rules: packages/featuremap/README.md.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { changedFiles, select, selectChanged, splitPatterns, unmatchedPatterns, type Feature } from 'featuremap';
import { adapter } from '../e2e/featuremap.adapter.ts';
import { features, journeys } from '../e2e/features/index.ts';
import { corePath, layout, ROOT } from './lib/layout.ts';
import { filesSinceLive, speedFiles } from './lib/speed.ts';
import { LOCAL_BUILD_DIR } from './local-build.ts';
import type { Profile } from '../e2e/quality/budgets.ts';
import { dedupedScansByArea, flowRunsOnProfile, includeFlowForMode, parseQualityMode, perfFlowsFor, type QualityMode } from '../e2e/quality/lib/plan.ts';
import { writeMarkdown, type ResultsDoc } from '../e2e/quality/report.ts';

const args = process.argv.slice(2);
const pass: string[] = [];
const patterns: string[] = [];
let changed = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--feature' || a === '--features') patterns.push(...splitPatterns(args[++i]));
  else if (a.startsWith('--feature=')) patterns.push(...splitPatterns(a.slice('--feature='.length)));
  else if (a === '--changed') changed = true;
  else pass.push(a);
}

const env: NodeJS.ProcessEnv = { ...process.env };
const mode = parseQualityMode(env.QUALITY_MODE);
let chosen: Feature[] = features;

if (patterns.length || changed) {
  const bad = unmatchedPatterns(features, patterns);
  if (bad.length) (console.error(`quality: no feature matches ${bad.join(', ')} (npm run features -- list)`), process.exit(2));
  let files: string[] | undefined;
  if (changed) {
    files = changedFiles(adapter.rootDir, adapter.extraRootDirs);
    const sel = selectChanged(features, files, adapter.sharedGlobs);
    console.log(sel.all ? `quality --changed: shared code changed (${sel.shared.slice(0, 3).join(', ')}${sel.shared.length > 3 ? ', ...' : ''}), selecting every feature` : `quality --changed: ${files.length} changed file(s)`);
  }
  chosen = select(features, patterns, { changedFiles: files, sharedGlobs: adapter.sharedGlobs });
  if (!chosen.length) (console.log('quality: no feature is affected, nothing to run.'), process.exit(0));
  console.log(`quality: ${chosen.length} feature(s): ${chosen.map((f) => f.id).join(', ')}`);
  env.FEATURE_IDS = chosen.map((f) => f.id).join(',');
} else if (env.FEATURE_IDS) {
  chosen = select(features, splitPatterns(env.FEATURE_IDS));
}

/** The harness lives in the core; its results and state land in the repo root. */
const QUALITY_CONFIG = corePath('e2e/quality/playwright.config.ts');

const runSync = (cmd: string, argv: string[], runEnv = env) => spawnSync(cmd, argv, { stdio: 'inherit', env: runEnv, cwd: ROOT }).status ?? 1;

const c113 = runSync('npm', ['run', '--silent', 'chrome113']);
if (c113 !== 0) process.exit(c113);

const isDirectPass =
  env.QUALITY_REUSE === '1' ||
  mode === 'perf' ||
  mode === 'nontimed' ||
  mode === 'timed' ||
  pass.some((a) => a === '--list' || a === '--project' || a.startsWith('--project=') || a === '--grep' || a === '-g' || a.startsWith('--grep=') || a === '--grep-invert' || a === '--ui' || a === '--debug' || a === '--headed');

if (isDirectPass) {
  process.exit(runSync('npx', ['playwright', 'test', '--config', QUALITY_CONFIG, ...pass]));
}

// Build once upfront when serving preview so parallel scan processes never race writing the entry's dist.
const target = env.QUALITY_TARGET === 'dev' ? 'dev' : 'preview';
if (target !== 'dev' && env.QUALITY_SKIP_BUILD !== '1') {
  const buildStatus = runSync('npm', ['run', layout.script('build')], { ...env, CLOUDFLARE_ENV: 'local' });
  if (buildStatus !== 0) process.exit(buildStatus);
  fs.copyFileSync(path.join(ROOT, '.dev.vars'), path.join(LOCAL_BUILD_DIR, '.dev.vars'));
  env.QUALITY_SKIP_BUILD = '1';
}

const allProfiles: Profile[] = ['phone', 'phone-throttled', 'frame'];
const allowedProjects = (env.QUALITY_PROJECTS?.split(',').filter(Boolean) as Profile[] | undefined) ?? allProfiles;

const hasScans = (device: 'phone' | 'tablet') => {
  const byArea = dedupedScansByArea(chosen, device);
  for (const entries of byArea.values()) if (entries.length) return true;
  return false;
};

const ownedFlows = perfFlowsFor(chosen, journeys, features);
const hasFlows = (profiles: Profile[], flowMode: QualityMode) =>
  ownedFlows.some(({ flow }) => includeFlowForMode(flow, flowMode) && profiles.some((p) => flowRunsOnProfile(flow, p)));

const runPhonePass1 = allowedProjects.includes('phone') && hasScans('phone');
const frameModePass1: QualityMode = mode === 'all' ? 'nontimed' : 'scans';
const runFramePass1 = allowedProjects.includes('frame') && (hasScans('tablet') || (mode === 'all' && hasFlows(['frame'], 'nontimed')));
const unchanged = env.QUALITY_PERF === 'auto' ? filesSinceLive(ROOT, corePath()) : null;
const skipTimed = !!unchanged && speedFiles(unchanged).length === 0;
if (skipTimed) console.log(`quality: ${unchanged.length} changed file(s), none can affect speed: timed journeys skipped (QUALITY_PERF=always runs them)`);
const timedProfiles = mode === 'all' && !skipTimed ? allowedProjects.filter((p) => hasFlows([p], 'timed')) : [];

interface TaskSpec {
  name: string;
  argv: string[];
  env: NodeJS.ProcessEnv;
}

const basePort = Number(env.QUALITY_PORT ?? 5192);
const phonePort = String(basePort);
const framePort = env.QUALITY_FRAME_PORT ?? String(basePort === 5198 ? 5195 : basePort + 1);

const qualityStateRoot = path.join(os.tmpdir(), `mantle-quality-${process.pid}`);
const pass1Tasks: TaskSpec[] = [];
if (runPhonePass1) {
  pass1Tasks.push({
    name: 'phone',
    argv: [...pass, '--project', 'phone'],
    env: {
      ...env,
      QUALITY_MODE: 'scans',
      QUALITY_PORT: phonePort,
      FD_STATE_DIR: path.join(qualityStateRoot, 'phone'),
      QUALITY_OUT_DIR: path.join(ROOT, 'test-results/quality-phone'),
    },
  });
}
if (runFramePass1) {
  pass1Tasks.push({
    name: 'frame',
    argv: [...pass, '--project', 'frame'],
    env: {
      ...env,
      QUALITY_MODE: frameModePass1,
      QUALITY_PORT: framePort,
      FD_STATE_DIR: path.join(qualityStateRoot, 'frame'),
      QUALITY_OUT_DIR: path.join(ROOT, 'test-results/quality-frame'),
    },
  });
}

const pass2Task: TaskSpec | null = timedProfiles.length
  ? {
      name: 'perf',
      argv: pass,
      env: {
        ...env,
        QUALITY_MODE: 'timed',
        QUALITY_PROJECTS: timedProfiles.join(','),
        QUALITY_PORT: String(basePort),
        FD_STATE_DIR: env.FD_STATE_DIR ?? path.join(qualityStateRoot, 'perf'),
        QUALITY_OUT_DIR: env.QUALITY_OUT_DIR ?? path.join(ROOT, 'test-results/quality'),
      },
    }
  : null;

const totalTasks = pass1Tasks.length + (pass2Task ? 1 : 0);
if (totalTasks === 0) {
  console.log('quality: no tests match the selected features/mode/profiles, nothing to run.');
  process.exit(0);
}

const date = new Date().toISOString().slice(0, 10);
const label = env.QUALITY_LABEL ?? 'run';
const finalPrefix = env.QUALITY_OUT ? path.resolve(ROOT, env.QUALITY_OUT) : path.join(ROOT, 'docs/quality/results', `${date}-${label}`);
const partsDir = path.join(ROOT, 'test-results/quality-parts');
const useTempOut = totalTasks > 1;
if (useTempOut) fs.mkdirSync(partsDir, { recursive: true });

const partOutOf = (name: string) => (useTempOut ? path.join(partsDir, `${process.pid}-${name}`) : finalPrefix);

const started = Date.now();
const results: Array<{ name: string; status: number; seconds: number; partOut: string }> = [];

try {
  if (pass1Tasks.length) {
    const prefixLines = pass1Tasks.length > 1;
    const p1 = await Promise.all(
      pass1Tasks.map((t) => {
        const partOut = partOutOf(t.name);
        return spawnPlaywright(t.name, t.argv, { ...t.env, QUALITY_OUT: partOut }, prefixLines).then((r) => ({ ...r, partOut }));
      }),
    );
    results.push(...p1);
  }

  if (pass2Task) {
    // timings are only comparable when nothing else competes for the CPU, and the steps before this one (e2e, the scans) just did
    await quietMachine();
    const partOut = partOutOf(pass2Task.name);
    const p2 = await spawnPlaywright(pass2Task.name, pass2Task.argv, { ...pass2Task.env, QUALITY_OUT: partOut }, false);
    results.push({ ...p2, partOut });
  }
} finally {
  fs.rmSync(qualityStateRoot, { recursive: true, force: true });
}

if (useTempOut) mergeResults(results, finalPrefix, date, label, target);

if (results.length > 1) {
  console.log('\n\x1b[1mquality summary\x1b[0m');
  for (const r of results) {
    console.log(`  ${r.status === 0 ? 'PASS' : 'FAIL'}  ${r.name.padEnd(7)} ${r.seconds.toFixed(0)}s`);
  }
  console.log(`  wall ${((Date.now() - started) / 60000).toFixed(1)} min`);
}

process.exit(results.some((r) => r.status !== 0) ? 1 : 0);

/** Waits for the load to drop under half the cores, five minutes at most (then measures anyway and lets the budgets judge). */
async function quietMachine(): Promise<void> {
  const limit = os.cpus().length / 2;
  for (let i = 0; i < 30 && os.loadavg()[0]! >= limit; i++) {
    if (i === 0) console.log(`quality: waiting for a quiet machine before the timed checks (load under ${limit})`);
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

function spawnPlaywright(name: string, argv: string[], childEnv: NodeJS.ProcessEnv, prefixOutput: boolean) {
  return new Promise<{ name: string; status: number; seconds: number }>((resolve) => {
    const t = Date.now();
    if (!prefixOutput) {
      const child = spawn('npx', ['playwright', 'test', '--config', QUALITY_CONFIG, ...argv], {
        cwd: ROOT,
        env: childEnv,
        stdio: 'inherit',
      });
      child.on('close', (code) => resolve({ name, status: code ?? 1, seconds: (Date.now() - t) / 1000 }));
      return;
    }
    const child: ChildProcess = spawn('npx', ['playwright', 'test', '--config', QUALITY_CONFIG, ...argv], {
      cwd: ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const emit = (line: string) => console.log(`[${name}] ${line}`);
    const pump = (stream: Readable) => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        const parts = (rest + chunk).split('\n');
        rest = parts.pop() ?? '';
        parts.forEach(emit);
      });
      stream.on('end', () => rest && emit(rest));
    };
    pump(child.stdout!);
    pump(child.stderr!);
    child.on('close', (code) => resolve({ name, status: code ?? 1, seconds: (Date.now() - t) / 1000 }));
  });
}

function mergeResults(parts: Array<{ name: string; status: number; partOut: string }>, prefix: string, runDate: string, runLabel: string, runTarget: string) {
  const docs: ResultsDoc[] = [];
  const details: unknown[] = [];
  for (const p of parts) {
    const jsonPath = `${p.partOut}.json`;
    const mdPath = `${p.partOut}.md`;
    const detailsPath = `${p.partOut}.details.json`;
    if (fs.existsSync(jsonPath)) {
      docs.push(JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as ResultsDoc);
      fs.rmSync(jsonPath, { force: true });
    }
    if (fs.existsSync(mdPath)) fs.rmSync(mdPath, { force: true });
    if (fs.existsSync(detailsPath)) {
      details.push(...(JSON.parse(fs.readFileSync(detailsPath, 'utf8')) as unknown[]));
      fs.rmSync(detailsPath, { force: true });
    }
  }
  if (!docs.length) return;
  const merged: ResultsDoc = {
    date: docs[0]!.date ?? runDate,
    label: docs[0]!.label ?? runLabel,
    status: docs.every((d) => d.status === 'passed') && parts.every((p) => p.status === 0) ? 'passed' : (docs.find((d) => d.status !== 'passed')?.status ?? 'failed'),
    target: docs[0]!.target ?? runTarget,
    rows: docs.flatMap((d) => d.rows),
    tests: docs.flatMap((d) => d.tests),
  };
  fs.mkdirSync(path.dirname(prefix), { recursive: true });
  fs.writeFileSync(`${prefix}.json`, JSON.stringify(merged, null, 1));
  fs.writeFileSync(`${prefix}.md`, writeMarkdown([merged]));
  if (details.length) fs.writeFileSync(`${prefix}.details.json`, JSON.stringify(details, null, 1));
  const retried = merged.tests.filter((t) => t.retriedAfter);
  console.log(`\nquality results: ${path.relative(ROOT, prefix)}.{json,md}  (${merged.rows.length} measurements, ${merged.rows.filter((r) => r.hard && !r.pass).length} over budget)`);
  if (retried.length) {
    console.log(`\nPassed only on retry (${retried.filter((t) => t.status === 'passed').length}) or failed both attempts (${retried.filter((t) => t.status !== 'passed').length}); the first attempt's miss:`);
    for (const t of retried) console.log(`  [${t.project}] ${t.title}: ${t.status}\n    ${(t.retriedAfter ?? '').split('\n').slice(0, 3).join('\n    ')}`);
  }
}
