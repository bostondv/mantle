/**
 * npm run verify: everything that must be green before pushing to main (the .githooks/pre-push hook runs it).
 * Runs independent steps in parallel phases and stops at the first failure with a summary. e2e and quality use their
 * own fixed ports (E2E_PORT 5197 phone, E2E_TABLET_PORT 5196 tablet, QUALITY_PORT 5198) so they never collide with
 * `npm run dev` (5173).
 *
 * Phases:
 *   1 (parallel): typecheck -> typecheck:self, lint, features, check:pii, boundary, test:scripts, test, test:cloud, build-local -> build:self
 *   2:            e2e (uses build-local in the entry's dist, apps/cloud/dist)
 *   3:            quality (runs after e2e for a quiet CPU, reusing build-local)
 *   4:            build, then size + check:dist + audit in parallel
 *
 * The gates run on the LOCAL PRODUCTION BUILD (mocks, fixed clock), built once by build-local and served by `vite preview`.
 * The production build (`build`, top-level config) comes after them, since it replaces the entry's dist; size and check:dist
 * measure that one. `boundary` runs the fast import grep (`npm run check:boundary`), while `typecheck:self` and `build:self`
 * verify the self-hosted entry in parallel (`npm run check:boundary -- --full` remains available for CI/release).
 * Where there is no apps/cloud (the public repo) there is no test:cloud, and the self-hosted entry is the one the gates build and
 * serve (so the separate build:self step is the same build and is left out). FD_ENTRY=apps/self does the same in the monorepo.
 *
 *   npm run verify                       all steps
 *   npm run verify -- --only build-local,e2e,quality  just these steps
 *   npm run verify -- --force            run every step even when this code already passed (or VERIFY_FORCE=1)
 *   VERIFY_ALL=1 npm run verify          run all of e2e and quality. Without it they are left out when the changed files cannot reach
 *                                        them (lib/speed.ts) and narrowed to the features those files affect (lib/select.ts)
 *   npm run verify -- --keep-going        run every step even after a failure (full report; exit code still 1)
 * Emergency bypass for the push hook only: SKIP_VERIFY=1 git push
 *
 * A full run that passes records its tree (lib/verified.ts). Running it again on the same code, here or in the deploy job, only
 * redoes the production build, size, check:dist and audit (advisories change with time, and the deploy needs the build).
 * The whole run holds the machine's `heavy` lock where there is one (lib/heavy.ts).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { underHeavy } from './lib/heavy.ts';
import { corePath, layout, ROOT, rootPath } from './lib/layout.ts';
import { appFiles, filesSinceLive, liveBase, speedFiles } from './lib/speed.ts';
import { covering, record, treeKey } from './lib/verified.ts';
import { LOCAL_BUILD_COMMAND } from './local-build.ts';

interface Step {
  name: string;
  cmd: string;
  ports?: string[];
}

interface StepResult {
  name: string;
  ok: boolean;
  s: number;
}

await underHeavy();

const env: NodeJS.ProcessEnv & { E2E_PORT: string; E2E_TABLET_PORT: string; QUALITY_PORT: string } = {
  ...process.env,
  CHROME113: 'required',
  E2E_PORT: process.env.E2E_PORT ?? '5197',
  E2E_TABLET_PORT: process.env.E2E_TABLET_PORT ?? '5196',
  QUALITY_PORT: process.env.QUALITY_PORT ?? '5198',
  E2E_TARGET: 'prod',
  QUALITY_SKIP_BUILD: '1',
  QUALITY_PERF: process.env.QUALITY_PERF ?? 'auto',
};

const steps: Step[] = [
  { name: 'typecheck', cmd: 'npm run typecheck' },
  // chained after typecheck when both run so concurrent `tsc -b` processes do not race on node_modules/.cache/tsc
  // the same command as typecheck unless the hosted entry is here
  ...(layout.isCloud ? [{ name: 'typecheck:self', cmd: 'npm run typecheck:self' }] : []),
  { name: 'lint', cmd: 'npm run lint' },
  { name: 'features', cmd: 'npm run features -- check' },
  // no personal data in tracked files (the names and coordinates come from PII_TERMS or the gitignored .pii.local)
  { name: 'check:pii', cmd: 'npm run check:pii' },
  { name: 'boundary', cmd: 'npm run check:boundary' },
  // the node tests of the scripts (seed, setup, the layout every other script resolves its paths through)
  { name: 'test:scripts', cmd: 'npm run test:scripts' },
  { name: 'test', cmd: 'npm test' },
  // the hosted entry's own suite: only where apps/cloud is
  ...(fs.existsSync(rootPath('apps/cloud')) ? [{ name: 'test:cloud', cmd: 'npm run test:cloud' }] : []),
  // the local production build (mocks, fixed clock) that e2e and quality serve; .dev.vars goes back in for the Worker's SESSION_KEY
  { name: 'build-local', cmd: LOCAL_BUILD_COMMAND },
  // chained after build-local when both run so concurrent `npm run icons -w @fd/web` runs do not race on icons.svg; when the gates
  // already build the self-hosted entry this is the same dist, and its production build would replace the local one they serve
  ...(layout.isCloud ? [{ name: 'build:self', cmd: 'npm run build:self' }] : []),
  { name: 'e2e', cmd: 'npm run e2e', ports: [env.E2E_PORT, env.E2E_TABLET_PORT] },
  { name: 'quality', cmd: 'npm run quality', ports: [env.QUALITY_PORT] },
  // the production build replaces the entry's dist, so it runs after the gates; size and check:dist measure it
  { name: 'build', cmd: `npm run ${layout.script('build')}` },
  { name: 'size', cmd: 'npm run size' },
  { name: 'check:dist', cmd: 'npm run check:dist' },
  { name: 'audit', cmd: 'pnpm audit --prod --audit-level=high' },
];

const byName = new Map(steps.map((s) => [s.name, s]));
const ALIASES: Record<string, string> = { 'check:boundary': 'boundary' };

// Each phase runs its lanes in parallel; steps within a lane run sequentially.
// `test:cloud` -> `test` avoids running two 7-isolate workerd pools simultaneously on 16 GB RAM, keeping `test` fast and flake-free.
const phases: string[][][] = [
  [['typecheck', 'typecheck:self'], ['lint'], ['features'], ['check:pii'], ['boundary'], ['test:scripts'], ['test:cloud', 'test'], ['build-local', 'build:self']],
  [['e2e']],
  [['quality']],
  [['build']],
  [['size'], ['check:dist'], ['audit']],
];

const args = process.argv.slice(2);
const onlyIdx = args.indexOf('--only');
const rawOnly = onlyIdx !== -1 ? args[onlyIdx + 1]?.split(',').filter(Boolean) : undefined;
if (onlyIdx !== -1 && (!rawOnly || rawOnly.length === 0)) {
  console.error(`--only requires a comma-separated list of steps (${steps.map((s) => s.name).join(', ')})`);
  process.exit(2);
}
const only = rawOnly?.map((o) => ALIASES[o] ?? o);
if (only) {
  for (const o of only) {
    if (!byName.has(o)) {
      console.error(`unknown step "${o}" (steps: ${steps.map((s) => s.name).join(', ')})`);
      process.exit(2);
    }
  }
}
const keepGoing = args.includes('--keep-going');
const selectedSet = new Set(only ?? steps.map((s) => s.name));
// e2e and quality are left out when nothing changed since the last deploy can reach them. --only runs what it names.
const forced = only || process.env.VERIFY_ALL === '1';
const changed = forced ? null : filesSinceLive(ROOT, corePath());
if (changed) {
  const skip = (name: string, why: string) => {
    selectedSet.delete(name);
    console.log(`verify: ${name} skipped, ${changed.length} changed file(s) and none ${why} (VERIFY_ALL=1 runs it)`);
  };
  if (!appFiles(changed).length) skip('e2e', 'is app code');
  if (!speedFiles(changed).length && env.QUALITY_PERF !== 'always') skip('quality', 'is UI or can affect speed');
}
// and each runs only the features the change affects (lib/select.ts)
if (!forced) for (const name of ['e2e', 'quality']) byName.get(name)!.cmd += ' -- --changed';

// A run narrowed by hand neither counts as a pass nor is skipped by one.
const wholeRun = !only && !env.FEATURE_IDS && !env.QUALITY_PROJECTS && !env.QUALITY_MODE && env.QUALITY_ENFORCE !== '0';
const force = args.includes('--force') || env.VERIFY_FORCE === '1';
const currentKey = (): string | null => {
  try {
    return treeKey(ROOT, corePath());
  } catch {
    return null;
  }
};
const key = wholeRun ? currentKey() : null;
const base = liveBase(ROOT);
const passed = key && !force ? covering(ROOT, key, { all: process.env.VERIFY_ALL === '1' || env.QUALITY_PERF === 'always', base }) : undefined;
if (passed) {
  // what the deploy still needs from this checkout, and what can change without the code changing
  const still = ['build', 'size', 'check:dist', 'audit'];
  for (const name of selectedSet) if (!still.includes(name)) selectedSet.delete(name);
  console.log(`verify: this code already passed at ${passed.at}, running only ${still.join(', ')} (--force runs everything)`);
}
const selected = steps.filter((s) => selectedSet.has(s.name));

const portBusy = (port: string) =>
  new Promise<boolean>((resolve) => {
    const s = net.connect({ port: Number(port), host: '127.0.0.1' });
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

function killChildTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // already exited
    }
  }
}

const activeChildren = new Set<ChildProcess>();

function runCommand(cmd: string, buffered: boolean): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, {
      shell: true,
      env,
      detached: buffered,
      stdio: buffered ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    activeChildren.add(child);
    let output = '';
    if (buffered) {
      child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
    }
    child.once('error', (err) => {
      activeChildren.delete(child);
      resolve({ ok: false, output: `${output}\n${err.message}`.trim() });
    });
    child.once('close', (code) => {
      activeChildren.delete(child);
      resolve({ ok: code === 0, output });
    });
  });
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    for (const child of activeChildren) killChildTree(child);
    process.exit(130);
  });
}

const resultsByName = new Map<string, StepResult>();
const started = Date.now();
let failed = false;

// Parallel Phase 1 runs workerd suites alongside typecheck/lint/builds, so give 5s tests headroom for CPU contention.
const parallelTestFlags: Record<string, string> = {
  test: ' -- --testTimeout=30000',
  'test:cloud': ' -- --testTimeout=30000',
};

async function runStep(step: Step, buffered: boolean, isAborted: () => boolean): Promise<boolean> {
  for (const p of step.ports ?? []) {
    if (await portBusy(p)) {
      console.error(`\nverify: port ${p} (needed by ${step.name}) is already in use. Stop whatever listens there (lsof -i :${p}) or set E2E_PORT / QUALITY_PORT.`);
      resultsByName.set(step.name, { name: step.name, ok: false, s: 0 });
      return false;
    }
  }
  const cmd = buffered && parallelTestFlags[step.name] ? `${step.cmd}${parallelTestFlags[step.name]}` : step.cmd;
  if (!buffered) console.log(`\n\x1b[1m=== verify: ${step.name} (${cmd}) ===\x1b[0m`);
  const t = Date.now();
  const { ok, output } = await runCommand(cmd, buffered);
  if (!ok && isAborted()) return false;
  const s = (Date.now() - t) / 1000;
  resultsByName.set(step.name, { name: step.name, ok, s });
  if (buffered) {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${step.name} (${s.toFixed(1)}s)`);
    if (!ok && output.trim()) {
      console.error(`\n\x1b[1m--- ${step.name} (${cmd}) output ---\x1b[0m`);
      process.stderr.write(output.endsWith('\n') ? output : `${output}\n`);
    }
  }
  return ok;
}

for (const phase of phases) {
  const activeLanes = phase.map((lane) => lane.filter((name) => selectedSet.has(name))).filter((lane) => lane.length > 0);
  if (activeLanes.length === 0) continue;

  const concurrent = activeLanes.length > 1;
  if (concurrent) {
    const names = activeLanes.flat();
    console.log(`\n\x1b[1m=== verify phase (parallel): ${names.join(', ')} ===\x1b[0m`);
  }

  let aborted = false;
  await Promise.all(
    activeLanes.map(async (lane) => {
      for (const name of lane) {
        if (aborted) return;
        const ok = await runStep(byName.get(name)!, concurrent, () => aborted);
        if (!ok) {
          if (aborted) return;
          failed = true;
          if (!keepGoing) {
            aborted = true;
            for (const child of activeChildren) killChildTree(child);
            return;
          }
        }
      }
    }),
  );

  if (failed && !keepGoing) break;
}

const results = selected.map((s) => resultsByName.get(s.name)).filter((r): r is StepResult => r !== undefined);
console.log('\n\x1b[1mverify summary\x1b[0m');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(15)} ${r.s.toFixed(1)}s`);
const notRun = selected.filter((s) => !resultsByName.has(s.name)).map((s) => s.name);
if (notRun.length) console.log(`  not run: ${notRun.join(', ')}`);
const bad = results.filter((r) => !r.ok).map((r) => r.name);
const totalS = (Date.now() - started) / 1000;
const totalLabel = totalS >= 60 ? `${(totalS / 60).toFixed(1)} min (${totalS.toFixed(1)}s)` : `${totalS.toFixed(1)}s`;
// only if the code is still what it was when the run started
if (!failed && !passed && key && currentKey() === key) record({ key, all: !changed, base: changed ? base : null, at: new Date().toISOString() });
console.log(failed ? `\nverify FAILED at: ${bad.join(', ')}  (${totalLabel})` : `\nverify OK  (${totalLabel})`);
process.exit(failed ? 1 : 0);
