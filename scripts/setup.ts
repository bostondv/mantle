/**
 * Interactive setup for self-hosted Mantle (`apps/self`).
 * Creates the R2 bucket and KV namespace on your Cloudflare account, writes `apps/self/wrangler.jsonc`
 * from `apps/self/wrangler.example.jsonc`, deploys the Worker, sets secrets (`SESSION_KEY`, `OPERATOR_TOKEN`,
 * and optional Google OAuth credentials), creates the first household, and prints a one-time sign-in link.
 *
 * The household and lobby live in Durable Objects with SQLite storage, so no D1 database is needed.
 *
 *   npm run setup
 *   npm run setup -- --skip-deploy
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deployProblems, stripJsonc } from './lib/deploy-check.ts';
import { findBuiltSelfConfig, SELF_CONFIG, SELF_EXAMPLE_CONFIG } from './deploy-self.ts';
import { checkHouseholdFile, householdSummary, primaryOf, type HouseholdFile } from './household-sql.ts';
import { operatorPost } from './operator-call.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOUSEHOLD_FILE = path.join(ROOT, 'household.json');
const DEFAULT_WORKER_NAME = 'mantle-self';
const DEFAULT_COLOR = '#3D74F2';
const DEFAULT_LOGIN_LIMIT_ID = '1001';
const DEFAULT_PAIR_LIMIT_ID = '1002';

export interface SelfConfigValues {
  name: string;
  bucketName: string;
  kvId: string;
  publicOrigin: string;
  workersDev: boolean;
  loginLimitNamespaceId?: string;
  pairLimitNamespaceId?: string;
}

export interface SetupArgs {
  name?: string;
  origin?: string;
  bucket?: string;
  kvId?: string;
  householdName?: string;
  timezone?: string;
  memberName?: string;
  memberEmail?: string;
  skipGoogle: boolean;
  skipDeploy: boolean;
  nonInteractive: boolean;
}

/** Validates and normalizes an http(s) origin URL (no trailing slash). */
export function normalizeOrigin(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid origin URL: "${raw}". Include https://, for example https://family.example.com`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Origin must use http:// or https://: "${raw}"`);
  }
  return url.origin;
}

/** True when the origin points at a `*.workers.dev` subdomain. */
export function isWorkersDevOrigin(origin: string): boolean {
  try {
    return new URL(origin).hostname.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

/** Turns a display name into a valid member id (`^[a-z0-9][a-z0-9-]{0,39}$`). */
export function slugifyId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'owner';
}

/** Builds and validates the initial single-adult household file. */
export function buildHouseholdFile(input: {
  householdName: string;
  timezone: string;
  memberName: string;
  memberEmail: string;
  color?: string;
  location?: { name: string; lat: number; lon: number };
}): HouseholdFile {
  const file: HouseholdFile = {
    name: input.householdName.trim(),
    timezone: input.timezone.trim(),
    ...(input.location ? { location: input.location } : {}),
    members: [
      {
        id: slugifyId(input.memberName),
        name: input.memberName.trim(),
        color: input.color ?? DEFAULT_COLOR,
        email: input.memberEmail.trim().toLowerCase(),
      },
    ],
  };
  return checkHouseholdFile(file);
}

/** Renders `apps/self/wrangler.jsonc` from `apps/self/wrangler.example.jsonc`, leaving `env.local` intact. */
export function renderSelfWranglerConfig(template: string, values: SelfConfigValues): string {
  const config = JSON.parse(stripJsonc(template)) as Record<string, unknown>;
  const origin = normalizeOrigin(values.publicOrigin);

  config.name = values.name;
  config.workers_dev = values.workersDev;

  const r2Buckets = config.r2_buckets as Array<Record<string, unknown>> | undefined;
  if (!r2Buckets?.length) throw new Error('Template is missing r2_buckets');
  r2Buckets[0]!.bucket_name = values.bucketName;

  const kvNamespaces = config.kv_namespaces as Array<Record<string, unknown>> | undefined;
  if (!kvNamespaces?.length) throw new Error('Template is missing kv_namespaces');
  kvNamespaces[0]!.id = values.kvId;

  const rateLimits = config.ratelimits as Array<Record<string, unknown>> | undefined;
  if (rateLimits) {
    for (const rl of rateLimits) {
      if (rl.name === 'LOGIN_LIMIT') rl.namespace_id = values.loginLimitNamespaceId ?? DEFAULT_LOGIN_LIMIT_ID;
      else if (rl.name === 'PAIR_LIMIT') rl.namespace_id = values.pairLimitNamespaceId ?? DEFAULT_PAIR_LIMIT_ID;
    }
  }

  const vars = (config.vars ?? {}) as Record<string, unknown>;
  vars.PUBLIC_ORIGIN = origin;
  config.vars = vars;

  const rendered = `// Generated by \`npm run setup\` from apps/self/wrangler.example.jsonc (gitignored).\n${JSON.stringify(config, null, 2)}\n`;
  const problems = deployProblems(rendered);
  if (problems.length > 0) {
    throw new Error(`Rendered wrangler.jsonc still has placeholders: ${problems.join(', ')}`);
  }
  return rendered;
}

/** Extracts a 32-hex KV namespace id from Wrangler's create or list output. */
export function parseKvNamespaceId(output: string): string | null {
  const trimmed = output.trim();
  try {
    const parsed = JSON.parse(trimmed) as { id?: unknown } | Array<{ id?: unknown; title?: unknown }>;
    if (parsed && !Array.isArray(parsed) && typeof parsed.id === 'string' && /^[0-9a-f]{32}$/i.test(parsed.id)) {
      return parsed.id;
    }
  } catch {
    // wrangler prints human-readable text when not returning JSON
  }
  const match = /"?id"?\s*[:=]\s*"?([0-9a-f]{32})"?/i.exec(output);
  return match?.[1] ?? null;
}

/** Finds an existing KV namespace id by title from `wrangler kv namespace list` JSON output. */
export function findKvNamespaceIdByTitle(listOutput: string, title: string): string | null {
  try {
    const parsed = JSON.parse(listOutput) as Array<{ id?: unknown; title?: unknown }>;
    if (!Array.isArray(parsed)) return null;
    const hit = parsed.find((entry) => entry.title === title || String(entry.title ?? '').endsWith(`-${title}`));
    return typeof hit?.id === 'string' && /^[0-9a-f]{32}$/i.test(hit.id) ? hit.id : null;
  } catch {
    return null;
  }
}

/** Best-effort extraction of the account's `*.workers.dev` subdomain from Wrangler output. */
export function parseWorkersSubdomain(output: string): string | null {
  const match = /https:\/\/[a-z0-9-]+\.([a-z0-9-]+)\.workers\.dev/i.exec(output);
  return match?.[1] ?? null;
}

export function secretPutArgs(configPath: string, name: string): string[] {
  return ['wrangler', 'secret', 'put', name, '--config', configPath];
}

export function parseArgs(argv: string[]): SetupArgs {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  return {
    name: value('--name'),
    origin: value('--origin'),
    bucket: value('--bucket'),
    kvId: value('--kv-id'),
    householdName: value('--household'),
    timezone: value('--timezone'),
    memberName: value('--member-name'),
    memberEmail: value('--member-email'),
    skipGoogle: argv.includes('--skip-google'),
    skipDeploy: argv.includes('--skip-deploy'),
    nonInteractive: argv.includes('--non-interactive'),
  };
}

function runCapture(cmd: string, args: string[], input?: string): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function runInherit(cmd: string, args: string[]): void {
  const result = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function ensureWranglerAuth(): void {
  const check = runCapture('npx', ['wrangler', 'whoami']);
  if (check.status !== 0 || /not authenticated/i.test(`${check.stdout}\n${check.stderr}`)) {
    console.error('Not logged in to Cloudflare. Run `npx wrangler login` first, then re-run `npm run setup`.');
    process.exit(1);
  }
}

function ensureR2Bucket(bucketName: string): void {
  console.log(`Creating R2 bucket "${bucketName}"...`);
  const res = runCapture('npx', ['wrangler', 'r2', 'bucket', 'create', bucketName]);
  const combined = `${res.stdout}\n${res.stderr}`;
  if (res.status === 0) {
    console.log(`  Created R2 bucket "${bucketName}".`);
    return;
  }
  if (/already exists/i.test(combined)) {
    console.log(`  R2 bucket "${bucketName}" already exists; reusing it.`);
    return;
  }
  console.error(combined.trim() || `Failed to create R2 bucket "${bucketName}".`);
  process.exit(1);
}

function ensureKvNamespace(workerName: string): string {
  const title = `${workerName}-SHARED_CACHE`;
  console.log(`Creating KV namespace "${title}"...`);
  const res = runCapture('npx', ['wrangler', 'kv', 'namespace', 'create', title]);
  const combined = `${res.stdout}\n${res.stderr}`;
  if (res.status === 0) {
    const id = parseKvNamespaceId(combined);
    if (id) {
      console.log(`  Created KV namespace "${title}" (${id}).`);
      return id;
    }
  }
  if (/already exists|in use|duplicate/i.test(combined) || res.status !== 0) {
    const list = runCapture('npx', ['wrangler', 'kv', 'namespace', 'list']);
    const existingId = findKvNamespaceIdByTitle(list.stdout, title);
    if (existingId) {
      console.log(`  KV namespace "${title}" already exists (${existingId}); reusing it.`);
      return existingId;
    }
  }
  console.error(combined.trim() || `Failed to create KV namespace "${title}".`);
  process.exit(1);
}

function putSecret(configPath: string, name: string, value: string): void {
  const res = runCapture('npx', secretPutArgs(configPath, name), value);
  if (res.status !== 0) {
    console.error(`Failed to set secret ${name}.`);
    if (res.stderr.trim()) console.error(res.stderr.trim());
    process.exit(1);
  }
  console.log(`  Set secret ${name}.`);
}

async function promptText(rl: ReturnType<typeof createInterface>, label: string, fallback?: string): Promise<string> {
  const suffix = fallback ? ` [${fallback}]` : '';
  const answer = (await rl.question(`${label}${suffix}: `)).trim();
  return answer || fallback || '';
}

async function promptRequired(rl: ReturnType<typeof createInterface>, label: string, fallback?: string): Promise<string> {
  while (true) {
    const value = await promptText(rl, label, fallback);
    if (value) return value;
    console.log('  A value is required.');
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(SELF_EXAMPLE_CONFIG)) {
    console.error('apps/self/wrangler.example.jsonc is missing.');
    process.exit(1);
  }

  ensureWranglerAuth();

  const defaultTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const rl = args.nonInteractive ? null : createInterface({ input: process.stdin, output: process.stdout });

  let workerName: string;
  let publicOrigin: string;
  let bucketName: string;
  let household: HouseholdFile;
  let googleClientId = '';
  let googleClientSecret = '';

  try {
    console.log('\nMantle self-hosted setup');
    console.log('Creates an R2 bucket and KV namespace, writes apps/self/wrangler.jsonc, and sets up your household.');
    console.log('Durable Objects provide per-household SQLite storage, so no D1 database is needed.\n');

    workerName = args.name ?? (rl ? await promptRequired(rl, 'Worker name', DEFAULT_WORKER_NAME) : DEFAULT_WORKER_NAME);
    const rawOrigin = args.origin ?? (rl ? await promptRequired(rl, 'Public origin URL (e.g. https://mantle-self.<subdomain>.workers.dev or https://family.example.com)') : '');
    if (!rawOrigin) throw new Error('--origin is required in --non-interactive mode');
    publicOrigin = normalizeOrigin(rawOrigin);

    bucketName = args.bucket ?? `${workerName}-photos`;
    if (!args.bucket && rl) bucketName = await promptRequired(rl, 'R2 bucket name for photos', bucketName);

    const householdName = args.householdName ?? (rl ? await promptRequired(rl, 'Household name', 'Our Family') : 'Our Family');
    const timezone = args.timezone ?? (rl ? await promptRequired(rl, 'Time zone (IANA)', defaultTz) : defaultTz);
    const memberName = args.memberName ?? (rl ? await promptRequired(rl, 'Primary adult name') : '');
    const memberEmail = args.memberEmail ?? (rl ? await promptRequired(rl, 'Primary adult email') : '');
    if (!memberName || !memberEmail) throw new Error('--member-name and --member-email are required in --non-interactive mode');

    household = buildHouseholdFile({ householdName, timezone, memberName, memberEmail });

    if (!args.skipGoogle && rl) {
      console.log('\nGoogle OAuth is optional. Without it, the app works with its built-in calendar and one-time sign-in links.');
      const wantGoogle = (await promptText(rl, 'Configure Google OAuth now? (y/N)', 'N')).toLowerCase();
      if (wantGoogle === 'y' || wantGoogle === 'yes') {
        googleClientId = await promptRequired(rl, 'Google OAuth Client ID');
        googleClientSecret = await promptRequired(rl, 'Google OAuth Client Secret');
      }
    }
  } finally {
    rl?.close();
  }

  ensureR2Bucket(bucketName);
  const kvId = args.kvId ?? ensureKvNamespace(workerName);

  const template = fs.readFileSync(SELF_EXAMPLE_CONFIG, 'utf8');
  const wranglerConfig = renderSelfWranglerConfig(template, {
    name: workerName,
    bucketName,
    kvId,
    publicOrigin,
    workersDev: isWorkersDevOrigin(publicOrigin),
  });
  fs.writeFileSync(SELF_CONFIG, wranglerConfig, 'utf8');
  console.log(`\nWrote ${path.relative(ROOT, SELF_CONFIG)}.`);

  fs.writeFileSync(HOUSEHOLD_FILE, `${JSON.stringify(household, null, 2)}\n`, { mode: 0o600 });
  console.log(`Wrote ${path.relative(ROOT, HOUSEHOLD_FILE)} (gitignored).`);

  if (args.skipDeploy) {
    console.log('\nSkipping deploy (--skip-deploy). Next steps:');
    console.log('  1. Run `npm run deploy:self`');
    console.log('  2. Set SESSION_KEY and OPERATOR_TOKEN secrets on the deployed Worker');
    console.log('  3. Run `OPERATOR_TOKEN=... npm run household:import -- household.json --origin ' + publicOrigin + ' --yes-remote`');
    console.log('  4. Run `OPERATOR_TOKEN=... npm run signin-link -- ' + primaryOf(household) + ' --origin ' + publicOrigin + ' --yes-remote`');
    return;
  }

  console.log('\nDeploying Worker...');
  runInherit('npm', ['run', 'deploy:self']);

  const builtConfig = findBuiltSelfConfig(ROOT, workerName);
  if (!builtConfig) {
    console.error('Could not find built wrangler.json under apps/self/dist/.');
    process.exit(1);
  }

  const sessionKey = randomBytes(32).toString('hex');
  const operatorToken = randomBytes(32).toString('hex');

  console.log('\nSetting Worker secrets...');
  putSecret(builtConfig, 'SESSION_KEY', sessionKey);
  putSecret(builtConfig, 'OPERATOR_TOKEN', operatorToken);
  if (googleClientId && googleClientSecret) {
    putSecret(builtConfig, 'GOOGLE_CLIENT_ID', googleClientId);
    putSecret(builtConfig, 'GOOGLE_CLIENT_SECRET', googleClientSecret);
  }

  console.log(`\nCreating household on ${publicOrigin}...`);
  const setupRes = await operatorPost(publicOrigin, operatorToken, '/api/operator/setup', { file: household, overwrite: false });
  if (setupRes.status === 200) {
    console.log(`  Created household (${String(setupRes.json['members'])} member(s)).`);
    for (const line of householdSummary(household)) console.log(`  ${line}`);
  } else if (setupRes.status === 409) {
    console.log('  Household is already set up; keeping existing data.');
  } else {
    console.error(`  Failed to create household (${setupRes.status}: ${String(setupRes.json['error'] ?? 'unknown')}).`);
    process.exit(1);
  }

  const primaryId = primaryOf(household);
  const linkRes = await operatorPost(publicOrigin, operatorToken, '/api/operator/signin-link', { member_id: primaryId });
  if (linkRes.status === 201 && typeof linkRes.json['url'] === 'string') {
    console.log('\nDone! Open this one-time sign-in link (valid 10 minutes):');
    console.log(`  ${linkRes.json['url']}`);
  } else {
    console.error(`Could not create sign-in link (${linkRes.status}: ${String(linkRes.json['error'] ?? 'unknown')}).`);
    process.exit(1);
  }

  console.log('\nLater updates: run `npm run deploy:self`.');
  if (!googleClientId) {
    console.log('Google sync is off. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets later if you want to enable it.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : 'setup failed');
    process.exit(1);
  });
}
