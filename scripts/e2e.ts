/**
 * npm run e2e [-- <flags>]: the Playwright e2e suite (e2e/playwright.config.ts), optionally narrowed by feature.
 *
 *   npm run e2e                           everything (generated feature tests + all hand-written specs)
 *   npm run e2e -- --feature meals        generated tests of feature `meals` and its sub-features, plus hand-written tests tagged @feat:meals...
 *   npm run e2e -- --feature 'meals.add-*,lists'
 *   npm run e2e -- --changed              features affected by the files changed since what is live (lib/select.ts), plus untagged tests
 *   anything else is passed to Playwright (--project phone, --headed, a file path ...)
 *
 * E2E_TARGET=prod (the final gate, npm run verify): the local production build in the entry's dist, apps/cloud/dist (built once by verify), not
 * the dev server. Without --project, phone and tablet shard in parallel (default 3 phone shards and 1 tablet; E2E_SHARDS=n sets both), each with
 * its own server, port, state folder (restored from the warmed seed cache), and E2E_OUT (test-results/phone-1, etc.).
 * Selection flags narrow all shards. With --project, one run.
 * Selection rules: packages/featuremap/README.md. With --feature, hand-written tests that carry no @feat tag are not run.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { features } from '../e2e/features/index.ts';
import { corePath, ROOT } from './lib/layout.ts';
import { featuresFor } from './lib/select.ts';
import { appFiles, filesSinceLive } from './lib/speed.ts';
import { select, splitPatterns, unmatchedPatterns } from 'featuremap';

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

const env: NodeJS.ProcessEnv = { ...process.env, CLOUDFLARE_ENV: 'local' };
const run = (cmd: string, argv: string[]) => spawnSync(cmd, argv, { stdio: 'inherit', env, shell: false }).status ?? 1;

if (patterns.length || changed) {
  const bad = unmatchedPatterns(features, patterns);
  if (bad.length) (console.error(`e2e: no feature matches ${bad.join(', ')} (npm run features -- list)`), process.exit(2));
  let chosen = select(features, patterns);
  if (changed) {
    const files = filesSinceLive(ROOT, corePath());
    const affected = await featuresFor('e2e', files && appFiles(files));
    chosen = chosen.filter((f) => affected.includes(f));
  }
  // an explicit --feature that matches nothing affected has nothing to run; --changed alone still runs the untagged tests
  if (!chosen.length && patterns.length) (console.log('e2e: no feature is affected, nothing to run.'), process.exit(0));
  console.log(`e2e: ${chosen.length} feature(s): ${chosen.map((f) => f.id).join(', ')}`);
  env.FEATURE_IDS = chosen.map((f) => f.id).join(',');
  // hand-written tests are tagged @feat:<id>; the generated ones carry the same tag, so one --grep selects both
  if (chosen.length < features.length) {
    const alt = chosen.map((f) => f.id.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')).join('|');
    const tagged = alt ? `@feat:(${alt})(?![\\w.-])|` : '';
    // tests with no @feat tag belong to no feature, so --changed always runs them
    pass.push('--grep', changed ? `${tagged}^(?![\\s\\S]*@feat:)` : tagged.slice(0, -1), '--pass-with-no-tests');
  }
}

/** The suite lives in the core; the state and results it writes land in the repo root (the working folder). */
const E2E_CONFIG = corePath('e2e/playwright.config.ts');

const COUNT_KEYS = ['passed', 'failed', 'flaky', 'skipped', 'did not run', 'interrupted'] as const;
type CountKey = (typeof COUNT_KEYS)[number];
type Counts = Partial<Record<CountKey, number>>;

const gate =
  env.E2E_TARGET === 'prod' &&
  !pass.some((a) => a === '--project' || a.startsWith('--project=') || a === '--shard' || a.startsWith('--shard='));
if (gate) {
  const c113 = run('npm', ['run', '--silent', 'chrome113']);
  if (c113) process.exit(c113);
  process.exit(await runGate(pass));
}

// Day to day runs keep their own state in /tmp (db:reset wipes it), so they never bloat the worktree or reset .wrangler/state.
const ownsDayState = !env.FD_STATE_DIR;
const dayStateDir = env.FD_STATE_DIR ?? path.join(os.tmpdir(), `mantle-e2e-${process.pid}`);
env.FD_STATE_DIR = dayStateDir;
try {
  const status = run('npm', ['run', '--silent', 'chrome113']) || run('npx', ['playwright', 'test', '--config', E2E_CONFIG, ...pass]);
  process.exit(status);
} finally {
  if (ownsDayState) rmSync(dayStateDir, { recursive: true, force: true });
}

/** Reserves `count` distinct free TCP ports on localhost simultaneously so parallel shards never collide. */
async function allocatePorts(count: number): Promise<string[]> {
  const servers: net.Server[] = [];
  try {
    const ports = await Promise.all(
      Array.from({ length: count }, () =>
        new Promise<string>((resolve, reject) => {
          const s = net.createServer();
          servers.push(s);
          s.once('error', reject);
          s.listen(0, 'localhost', () => resolve(String((s.address() as net.AddressInfo).port)));
        }),
      ),
    );
    return ports;
  } finally {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => (s.listening ? s.close(() => resolve()) : resolve()))));
  }
}

function formatCounts(c: Counts): string {
  const parts = COUNT_KEYS.filter((k) => (c[k] ?? 0) > 0).map((k) => `${c[k]} ${k}`);
  return parts.length ? parts.join(', ') : '0 passed';
}

/** Parallel Playwright shards across phone and tablet; warms the seed cache once first so shards never race to build it. */
async function runGate(extra: string[]): Promise<number> {
  const started = Date.now();
  const rawShards = env.E2E_SHARDS;
  // phone runs every test, tablet only a subset, so phone gets more shards
  const shardsOf = (project: string) => (rawShards === undefined ? (project === 'phone' ? 3 : 1) : Number(rawShards));
  const shardsPerDevice = shardsOf('phone');
  if (!Number.isInteger(shardsPerDevice) || shardsPerDevice < 1) {
    console.error(`e2e: E2E_SHARDS must be a positive integer, got "${rawShards}"`);
    return 2;
  }

  const gateStateRoot = path.join(os.tmpdir(), `mantle-e2e-gate-${process.pid}`);
  const devices = ['phone', 'tablet'] as const;
  const planned = devices.flatMap((project) => Array.from({ length: shardsOf(project) }, (_, si) => ({ project, index: si + 1, of: shardsOf(project) })));
  const ports = rawShards === '1' ? [env.E2E_PORT ?? '5197', env.E2E_TABLET_PORT ?? '5196'] : await allocatePorts(planned.length);
  const shards = planned.map(({ project, index, of }, i) => {
    const label = of === 1 ? project : `${project}-${index}`;
    return {
      label,
      project,
      port: ports[i]!,
      state: path.join(gateStateRoot, label),
      out: `test-results/${label}`,
      shard: of === 1 ? undefined : `--shard=${index}/${of}`,
    };
  });

  try {
    // Warm the APFS seed cache once before spawning shards so all parallel webServers restore in <0.1s without racing.
    if (env.E2E_REUSE !== '1') {
      const warmSeed = spawnSync('npx', ['tsx', corePath('scripts/seed.ts'), '--reset'], {
        stdio: 'inherit',
        env: { ...env, FD_STATE_DIR: shards[0]!.state },
        shell: false,
      });
      if (warmSeed.status !== 0) return warmSeed.status ?? 1;
    }

    const results = await Promise.all(
      shards.map((s) =>
        playwright(s.label, [...extra, '--project', s.project, ...(s.shard ? [s.shard, '--pass-with-no-tests'] : [])], {
          ...env,
          E2E_PORT: s.port,
          FD_STATE_DIR: s.state,
          E2E_OUT: s.out,
        }),
      ),
    );

    const totals: Counts = {};
    console.log('\n\x1b[1me2e gate summary\x1b[0m');
    for (const r of results) {
      for (const k of COUNT_KEYS) if (r.counts[k]) totals[k] = (totals[k] ?? 0) + r.counts[k]!;
      const summary = r.hasResult ? formatCounts(r.counts) : 'no result line (see output above)';
      console.log(`  ${r.status === 0 ? 'PASS' : 'FAIL'}  ${r.label.padEnd(9)} ${(r.seconds / 60).toFixed(1)} min  ${summary}`);
    }
    console.log(`  TOTAL           ${((Date.now() - started) / 60000).toFixed(1)} min  ${formatCounts(totals)}`);
    return results.some((r) => r.status !== 0) ? 1 : 0;
  } finally {
    rmSync(gateStateRoot, { recursive: true, force: true });
  }
}

function playwright(label: string, argv: string[], childEnv: NodeJS.ProcessEnv) {
  return new Promise<{ label: string; status: number; seconds: number; counts: Counts; hasResult: boolean }>((resolve) => {
    const t = Date.now();
    const child: ChildProcess = spawn('npx', ['playwright', 'test', '--config', E2E_CONFIG, ...argv], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const counts: Counts = {};
    let hasResult = false;
    const emit = (line: string) => {
      const clean = line.replace(/\x1b\[[0-9;]*m/g, '');
      const m = /^\s+(\d+)\s+(passed|failed|flaky|skipped|did not run|interrupted)\b/.exec(clean);
      if (m) {
        const key = m[2] as CountKey;
        counts[key] = (counts[key] ?? 0) + Number(m[1]);
        hasResult = true;
      }
      console.log(`[${label}] ${line}`);
    };
    const lines = (stream: Readable) => {
      let rest = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        const parts = (rest + chunk).split('\n');
        rest = parts.pop() ?? '';
        parts.forEach(emit);
      });
      stream.on('end', () => rest && emit(rest));
    };
    lines(child.stdout!);
    lines(child.stderr!);
    child.on('close', (code) => resolve({ label, status: code ?? 1, seconds: (Date.now() - t) / 1000, counts, hasResult }));
  });
}
