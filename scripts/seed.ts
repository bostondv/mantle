/**
 * Seeds the local household objects from fixtures/ and the example household (household.example.json). No wrangler D1 or R2
 * commands: the rows go into each household's Durable Object through the local route (POST /api/test/seed, front/local.ts).
 *
 *   npm run db:reset          cloud: wipe the local state (objects, R2, control plane), migrate, seed demo and demo2
 *   npm run db:seed           cloud: seed demo and demo2 again, in place (no wipe)
 *   npm run db:reset:self     self-hosted: wipe, seed home
 *   tsx scripts/seed.ts [--entry cloud|self] [--reset] [--url <origin>] [--skip-images] [--sql-only <file>]
 *
 * Without --url the script starts a throwaway Vite dev server for the entry (its own config, its state folder from FD_STATE_DIR
 * or the entry's default, a free port, no inspector), seeds through it and stops it. --reset deletes the entry's object and R2
 * state first, so it must run while no server holds that state: the e2e and quality gates reset before they start theirs.
 * With --url the seed goes to a server already running (no reset, no second server). Seeding is idempotent: each household's
 * fixture tables are emptied and loaded again, and its other rows (sessions, rows the app wrote) stay.
 * The hosted demo households start on a 14-day trial, from the day they are seeded (their control plane rows and their object's
 * plan, both from apps/cloud/src/plans.ts). The self-hosted household keeps its own plan (self).
 * Without apps/cloud (the public repo) the hosted entry is not there to seed: the default entry is self, and `--entry cloud` is refused.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { CalendarFixture, ChoresFixture, ListsFixture, MealsFixture, PantryFixture, PhotosFixture, RecipesFixture } from '../fixtures/types.ts';
import type { Entitlements } from '../packages/shared/src/plan.ts';
import type { HouseholdFile } from './household-sql.ts';
import { corePath, isCloud, ROOT, rootPath } from './lib/layout.ts';
import { buildSeedSql, buildSeedStatements, type Entry, type Fixtures, householdPlan, type SeededHousehold } from './seed-sql.ts';

export { ROOT };
export const FIXTURES_DIR = corePath('fixtures');
/** The hosted entry's wrangler config (the control plane's D1 is declared there). Only read when the entry is cloud. */
const CLOUD_CONFIG = rootPath('apps/cloud/wrangler.jsonc');

const ENTRY_CONFIG: Record<Entry, string> = {
  cloud: rootPath('apps/cloud/vite.config.ts'),
  self: corePath('apps/self/vite.config.ts'),
};
/** Each entry's local state folder when FD_STATE_DIR is not set (the same defaults as packages/core/web/vite.base.ts). */
const DEFAULT_STATE: Record<Entry, string> = { cloud: '.wrangler/state', self: '.wrangler/state-self' };
/** The Durable Object and R2 folders of the local state, and the control plane's D1 (cloud only). Cache and KV are kept. */
const RESET_FOLDERS: Record<Entry, string[]> = { cloud: ['v3/do', 'v3/r2', 'v3/d1'], self: ['v3/do', 'v3/r2'] };
export const CACHE_ROOT = path.join(ROOT, '.wrangler/state-seed-cache');

export interface Upload {
  /** The key inside the household's prefix of the bucket. */
  key: string;
  /** The local file the bytes come from. */
  file: string;
}

export interface Options {
  entry: Entry;
  reset: boolean;
  url?: string;
  skipImages: boolean;
  sqlOnly?: string;
}

export class UsageError extends Error {}

const FLAGS = new Set(['--entry', '--reset', '--url', '--skip-images', '--sql-only']);

/** The command line, checked. Throws UsageError on anything it does not know. */
export function parseArgs(argv: string[]): Options {
  const value = (flag: string): string | undefined => {
    const at = argv.indexOf(flag);
    if (at < 0) return undefined;
    const next = argv[at + 1];
    if (next === undefined || next.startsWith('--')) throw new UsageError(`${flag} needs a value`);
    return next;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!FLAGS.has(arg)) throw new UsageError(`unknown option ${arg}`);
    if (arg === '--entry' || arg === '--url' || arg === '--sql-only') i++; // its value
  }
  const entry = value('--entry') ?? (isCloud ? 'cloud' : 'self');
  if (entry !== 'cloud' && entry !== 'self') throw new UsageError(`--entry is cloud or self, not ${entry}`);
  if (entry === 'cloud' && !fs.existsSync(rootPath('apps/cloud'))) throw new UsageError('--entry cloud needs apps/cloud, which this repo does not have');
  const url = value('--url');
  const reset = argv.includes('--reset');
  if (url !== undefined && reset) throw new UsageError('--reset needs the script to start the server (no --url): a running server holds the state');
  return { entry, reset, url, skipImages: argv.includes('--skip-images'), sqlOnly: value('--sql-only') };
}

/** The state folder an entry persists to: FD_STATE_DIR, else the entry's default. Absolute. */
export function stateDirFor(entry: Entry, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(ROOT, env.FD_STATE_DIR ?? DEFAULT_STATE[entry]);
}

/** Deletes the entry's object, R2 (and for cloud its D1) folders under a state folder. Returns the folders it removed. */
export function wipeState(stateDir: string, entry: Entry): string[] {
  const removed: string[] = [];
  for (const folder of RESET_FOLDERS[entry]) {
    const target = path.join(stateDir, folder);
    if (!fs.existsSync(target)) continue;
    fs.rmSync(target, { recursive: true, force: true });
    removed.push(folder);
  }
  return removed;
}

function walkFiles(targetPath: string, out: string[]): void {
  if (!fs.existsSync(targetPath)) return;
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    out.push(targetPath);
    return;
  }
  if (!stat.isDirectory()) return;
  const entries = fs.readdirSync(targetPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    walkFiles(path.join(targetPath, entry.name), out);
  }
}

/** Sorted repo files whose contents determine the freshly seeded local state. */
export function seedInputFiles(): string[] {
  const files: string[] = [];
  walkFiles(FIXTURES_DIR, files);
  walkFiles(corePath('household.example.json'), files);
  const scriptsDir = corePath('scripts');
  if (fs.existsSync(scriptsDir)) {
    for (const name of fs.readdirSync(scriptsDir).sort()) {
      if (/^seed.*\.ts$/.test(name)) files.push(path.join(scriptsDir, name));
    }
  }
  walkFiles(corePath('scripts/household-sql.ts'), files);
  walkFiles(corePath('packages/core/worker/src/household/file.ts'), files);
  // the hosted entry's inputs; walkFiles skips what a repo without apps/cloud does not have
  walkFiles(rootPath('apps/cloud/scripts/control-seed.ts'), files);
  walkFiles(rootPath('apps/cloud/scripts/control-seed-sql.ts'), files);
  // the hosted trial: the plan the demo households start on is computed from these (hostedPlan), and stored by the seed route
  walkFiles(rootPath('apps/cloud/src/plans.ts'), files);
  walkFiles(corePath('packages/core/worker/src/entitlements/plan.ts'), files);
  walkFiles(corePath('packages/core/worker/src/front/local.ts'), files);
  walkFiles(corePath('packages/core/worker/src/household/seed.ts'), files);
  walkFiles(corePath('packages/core/worker/migrations'), files);
  walkFiles(rootPath('apps/cloud/migrations'), files);
  return [...new Set(files)].sort();
}

/** The UTC day a seed is made on: the hosted trial starts that day, so a cached seed is only reused on the day it was made. */
const seedDay = (now: number = Date.now()): string => new Date(now).toISOString().slice(0, 10);

/** Deterministic content hash of all inputs that build the seeded local state. */
export function seedCacheHash(entry: Entry, skipImages: boolean, files = seedInputFiles(), day = seedDay()): string {
  const hash = createHash('sha256');
  hash.update(`entry:${entry}\n`);
  hash.update(`images:${skipImages ? 'skip' : 'with'}\n`);
  // the hosted trial ends 14 days after its seed: a cache made another day would hold a trial that has already ended, or not started
  if (entry === 'cloud') hash.update(`day:${day}\n`);
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    hash.update(`file:${rel}\n`);
    hash.update(fs.readFileSync(file));
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 16);
}

export function seedCacheDir(entry: Entry, skipImages: boolean, cacheRoot = CACHE_ROOT): string {
  return path.join(cacheRoot, `${entry}-${seedCacheHash(entry, skipImages)}`);
}

/** Copies a directory tree using APFS copy-on-write clones when supported, falling back to a plain recursive copy. */
export function copyDirCow(src: string, dst: string): void {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    execFileSync('cp', ['-cR', src, dst], { stdio: 'ignore' });
  } catch {
    fs.rmSync(dst, { recursive: true, force: true });
    execFileSync('cp', ['-R', src, dst], { stdio: 'ignore' });
  }
}

export function isSeedCacheValid(cacheDir: string, entry: Entry): boolean {
  if (!fs.existsSync(path.join(cacheDir, '.complete'))) return false;
  if (!fs.existsSync(path.join(cacheDir, 'v3/do'))) return false;
  if (entry === 'cloud' && !fs.existsSync(path.join(cacheDir, 'v3/d1'))) return false;
  return true;
}

/** Wipes target reset folders and restores them from cacheDir if valid. Returns true on a cache hit. */
export function restoreSeedCache(cacheDir: string, stateDir: string, entry: Entry): boolean {
  if (!isSeedCacheValid(cacheDir, entry)) return false;
  wipeState(stateDir, entry);
  for (const folder of RESET_FOLDERS[entry]) {
    const src = path.join(cacheDir, folder);
    if (fs.existsSync(src)) copyDirCow(src, path.join(stateDir, folder));
  }
  return true;
}

/** Atomically saves the freshly seeded reset folders into cacheDir. */
export function saveSeedCache(cacheDir: string, stateDir: string, entry: Entry): void {
  const cacheRoot = path.dirname(cacheDir);
  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmp = path.join(cacheRoot, `.tmp-${path.basename(cacheDir)}-${process.pid}-${Date.now()}`);
  try {
    for (const folder of RESET_FOLDERS[entry]) {
      const src = path.join(stateDir, folder);
      if (fs.existsSync(src)) copyDirCow(src, path.join(tmp, folder));
    }
    fs.writeFileSync(path.join(tmp, '.complete'), '');
    try {
      fs.renameSync(tmp, cacheDir);
    } catch {
      // Another process may have finished populating the same cache key concurrently.
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function loadFixtures(dir = FIXTURES_DIR): Fixtures {
  const read = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as T;
  return {
    household: JSON.parse(fs.readFileSync(corePath('household.example.json'), 'utf8')) as HouseholdFile,
    calendar: read<CalendarFixture>('calendar.json'),
    lists: read<ListsFixture>('lists.json'),
    chores: read<ChoresFixture>('chores.json'),
    recipes: read<RecipesFixture>('recipes.json'),
    meals: read<MealsFixture>('meals.json'),
    pantry: read<PantryFixture>('pantry.json'),
    photos: read<PhotosFixture>('photos.json'),
  };
}

/** The image files a household's fixtures need: photo display and thumb copies, and recipe photos. */
export function imageUploads(fx: Fixtures): Upload[] {
  const keys = new Set<string>();
  for (const p of fx.photos.photos) {
    keys.add(p.display_key);
    keys.add(p.thumb_key);
  }
  for (const r of fx.recipes.recipes) if (r.photo_key) keys.add(r.photo_key);
  return [...keys].sort().map((key) => ({ key, file: path.join(FIXTURES_DIR, 'photos', key) }));
}

/** A free TCP port on localhost, for the throwaway server. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, 'localhost', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Starts the entry's dev server in this process: the same config the dev script uses, persisting to stateDir, on a free port.
 * The Vite config reads its environment when it loads, so the variables are set before createServer.
 */
async function startLocalServer(entry: Entry, stateDir: string): Promise<{ origin: string; stop: () => Promise<void> }> {
  process.env.CLOUDFLARE_ENV = 'local';
  process.env.FD_STATE_DIR = stateDir;
  process.env.FD_NO_INSPECTOR = '1';
  const port = await freePort();
  const server: ViteDevServer = await createServer({
    configFile: ENTRY_CONFIG[entry],
    logLevel: 'error',
    server: { port, strictPort: true, host: 'localhost' },
  });
  await server.listen();
  return { origin: `http://localhost:${port}`, stop: () => server.close() };
}

/** Waits until the Worker answers the seed route: the first request starts workerd and bundles the Worker, which can take seconds. */
async function waitForRoute(origin: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      // an empty object is refused (400) by the route itself, which proves the Worker is serving it
      const res = await fetch(`${origin}/api/test/seed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (res.status < 500) return;
      last = res.status;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`the Worker at ${origin} did not answer the seed route in time (${String(last)})`);
}

export interface SeedReply {
  household: string;
  statements: number;
  images: number;
}

/**
 * Sends one household's statements, images and (hosted only) plan to the server. Images travel as base64 in the same JSON body.
 * The plan is stored by the route as the control plane's push would store it (front/local.ts).
 */
export async function postSeed(origin: string, household: string, statements: string[], uploads: Upload[], entitlements?: Entitlements): Promise<SeedReply> {
  const body = JSON.stringify({
    household,
    statements,
    images: uploads.map((u) => ({ key: u.key, base64: fs.readFileSync(u.file).toString('base64'), contentType: 'image/webp' })),
    ...(entitlements ? { entitlements } : {}),
  });
  const res = await fetch(`${origin}/api/test/seed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`seed ${household} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text) as SeedReply;
}

/** The hosted entry's control plane (CONTROL, D1): its migrations, applied to the local state. Nothing else is written here yet. */
function migrateControl(stateDir: string): void {
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'CONTROL', '--local', '--env', 'local', '--config', CLOUD_CONFIG, '--persist-to', stateDir], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

/** The control plane's plan mapping (apps/cloud/src/plans.ts), as far as the seed uses it. */
interface PlansModule {
  TRIAL_DAYS: number;
  entitlementsFor(state: { plan: string; plan_status: string; current_period_end: number | null; grace_until: number | null; comp_until: number | null }, now: number): Entitlements;
}

/**
 * The plan the hosted demo households start on: a trial that ends TRIAL_DAYS after `now`, what the control plane computes for the
 * control rows control-seed-sql.ts writes at that instant. Loaded only for the hosted entry (the self-hosted release has no apps/cloud).
 */
async function hostedPlan(now: number): Promise<Entitlements> {
  const plansFile = pathToFileURL(rootPath('apps/cloud/src/plans.ts')).href;
  const plans = (await import(plansFile)) as PlansModule;
  const state = { plan: 'trial', plan_status: 'trialing', current_period_end: now + plans.TRIAL_DAYS * 86_400_000, grace_until: null, comp_until: null };
  return plans.entitlementsFor(state, now);
}

async function seedHousehold(origin: string, plan: SeededHousehold, skipImages: boolean, entitlements?: Entitlements): Promise<void> {
  const statements = buildSeedStatements(plan.fixtures);
  const uploads = skipImages ? [] : imageUploads(plan.fixtures);
  const started = Date.now();
  const reply = await postSeed(origin, plan.household, statements, uploads, entitlements);
  const trial = entitlements?.trial_until ? `, on a trial until ${new Date(entitlements.trial_until).toISOString().slice(0, 10)}` : '';
  console.log(`  ${plan.household}: ${reply.statements} statements, ${reply.images} images${trial} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}

async function main(argv: string[]): Promise<void> {
  const opts = parseArgs(argv);
  const fx = loadFixtures();
  if (opts.sqlOnly) {
    fs.writeFileSync(opts.sqlOnly, buildSeedSql(fx));
    console.log(`wrote ${opts.sqlOnly}`);
    return;
  }
  const plan = householdPlan(opts.entry, fx);
  if (!opts.skipImages) {
    for (const p of plan) {
      const missing = imageUploads(p.fixtures).filter((u) => !fs.existsSync(u.file));
      if (missing.length) throw new Error(`Missing ${missing.length} image(s), e.g. ${missing[0]!.file}. Run: npx tsx scripts/make-images.ts`);
    }
  }

  const started = Date.now();
  if (opts.url) {
    console.log(`seeding the server at ${opts.url}`);
    for (const p of plan) await seedHousehold(opts.url, p, opts.skipImages);
  } else {
    const stateDir = stateDirFor(opts.entry);
    const cacheDir = opts.reset ? seedCacheDir(opts.entry, opts.skipImages) : undefined;
    if (cacheDir && restoreSeedCache(cacheDir, stateDir, opts.entry)) {
      console.log(`restored ${path.relative(ROOT, stateDir)} from seed cache (${path.basename(cacheDir)}) in ${((Date.now() - started) / 1000).toFixed(2)} s`);
      return;
    }
    if (opts.reset) {
      const removed = wipeState(stateDir, opts.entry);
      console.log(`reset ${path.relative(ROOT, stateDir)}: removed ${removed.join(', ') || 'nothing'}`);
    }
    // one instant for the control rows and the trial, so the object's plan and the control plane agree
    const now = Date.now();
    let hosted: Entitlements | undefined;
    if (opts.entry === 'cloud') {
      migrateControl(stateDir);
      // loaded only for the hosted entry: the self-hosted release has no apps/cloud
      const controlSeed = pathToFileURL(rootPath('apps/cloud/scripts/control-seed.ts')).href;
      const { seedControl } = (await import(controlSeed)) as { seedControl: (stateDir: string, now?: number, exampleFile?: string) => void };
      seedControl(stateDir, now, corePath('household.example.json'));
      hosted = await hostedPlan(now);
    }
    const server = await startLocalServer(opts.entry, stateDir);
    try {
      await waitForRoute(server.origin);
      for (const p of plan) await seedHousehold(server.origin, p, opts.skipImages, hosted);
    } finally {
      await server.stop();
    }
    if (cacheDir) {
      saveSeedCache(cacheDir, stateDir, opts.entry);
      console.log(`cached seed state at ${path.relative(ROOT, cacheDir)}`);
    }
  }
  console.log(`seed complete in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    if (err instanceof UsageError) console.error(`seed: ${err.message}\nusage: tsx scripts/seed.ts [--entry cloud|self] [--reset] [--url <origin>] [--skip-images] [--sql-only <file>]`);
    else console.error(`seed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
