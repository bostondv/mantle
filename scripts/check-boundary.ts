/**
 * The layering between the entries and the packages. ESLint enforces the same rule (eslint.config.js); this grep cannot be
 * lint-disabled.
 *   packages/** imports nothing from apps/ (apps/self, apps/cloud, apps/frame) and no @fd/self, @fd/cloud or @fd/frame package.
 *   apps/self never imports apps/cloud or @fd/cloud, so the self-hosted build never needs the hosted entry.
 * A path written as a string (a test pointing at apps/self/wrangler.jsonc) is not an import and is not flagged.
 *
 *   npm run check:boundary             the grep (fast; the pre-push hook runs it)
 *   npm run check:boundary -- --full   the grep, then the proof: copies the core (the repo without apps/cloud and any private/ dir;
 *                                      the public code only, when the core is a submodule) into a temp dir (outside node_modules),
 *                                      links node_modules there with no @fd/cloud, and runs typecheck:self, test and build:self in
 *                                      the copy. Where there is no apps/cloud it is the plain self-hosted proof.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureDevVars } from './dev-vars.ts';
import { CORE, ROOT } from './lib/layout.ts';

export { ROOT };

export interface Violation {
  file: string;
  specifier: string;
  reason: string;
}

interface Rule {
  reason: string;
  applies: (file: string) => boolean;
  /** `target` is the specifier, or for a relative one the repo-relative path it resolves to. */
  forbids: (target: string) => boolean;
}

const RULES: Rule[] = [
  {
    reason: 'packages/** must not import an app (apps/self, apps/cloud, apps/frame) or @fd/self, @fd/cloud, @fd/frame',
    applies: (file) => file.startsWith('packages/'),
    forbids: (target) => /^apps\//.test(target) || /^@fd\/(self|cloud|frame)(\/|$)/.test(target),
  },
  {
    reason: 'apps/self must not import apps/cloud or @fd/cloud (the self-hosted build cannot need the hosted entry)',
    applies: (file) => file.startsWith('apps/self/'),
    forbids: (target) => /^apps\/cloud(\/|$)/.test(target) || /^@fd\/cloud(\/|$)/.test(target),
  },
];

/** An ES import, export ... from, dynamic import, require, or a vi.mock / import.meta.glob of a module path. */
const SPECIFIER = /\b(?:from|import|require|mock|glob)\s*\(?\s*\[?\s*(['"])([^'"\n]+)\1/g;
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.wrangler', '.git']);

/** The source files under the given repo-relative directories, as repo-relative paths with their text. */
export function sourceFiles(dirs: string[], root: string = CORE): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  const walk = (rel: string): void => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && SOURCE.test(entry.name)) out.push({ path: child, text: fs.readFileSync(path.join(root, child), 'utf8') });
    }
  };
  for (const dir of dirs) walk(dir);
  return out;
}

/** The boundary violations in the given files (repo-relative paths). Pure: the tests feed it text. */
export function findViolations(files: Array<{ path: string; text: string }>): Violation[] {
  const found: Violation[] = [];
  for (const file of files) {
    const rule = RULES.find((r) => r.applies(file.path));
    if (!rule) continue;
    for (const match of file.text.matchAll(SPECIFIER)) {
      const specifier = match[2]!;
      const target = specifier.startsWith('.')
        ? path.posix.normalize(path.posix.join(path.posix.dirname(file.path), specifier))
        : specifier;
      if (rule.forbids(target)) found.push({ file: file.path, specifier, reason: rule.reason });
    }
  }
  return found;
}

/** The copy's workspace packages: every apps/* and packages/* (and packages/core/*) directory with a package.json. */
function workspaceDirs(root: string): string[] {
  const dirs: string[] = [];
  for (const parent of ['apps', 'packages', 'packages/core']) {
    const abs = path.join(root, parent);
    if (!fs.existsSync(abs)) continue;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = `${parent}/${entry.name}`;
      if (entry.isDirectory() && fs.existsSync(path.join(root, rel, 'package.json'))) dirs.push(rel);
    }
  }
  return dirs;
}

function gitFiles(root: string): string[] {
  const result = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split('\0').filter(Boolean);
}

/** Copies the core's tracked and untracked-not-ignored files, minus the hosted entry and any private/ directory. */
function copyRepo(dest: string): void {
  for (const rel of gitFiles(CORE)) {
    if (rel.startsWith('apps/cloud/') || /(^|\/)private\//.test(rel)) continue;
    const src = path.join(CORE, rel);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(src);
    } catch {
      continue; // deleted in the worktree but still in the index
    }
    const dst = path.join(dest, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), dst);
    else fs.copyFileSync(src, dst);
  }
}

/**
 * The copy's node_modules: a real directory that links every dependency to the original (so nothing is reinstalled), with the
 * @fd workspace links pointing into the copy and no @fd/cloud. Dot entries (.cache, .vite) stay the copy's own.
 */
function linkModules(dest: string): void {
  const nm = path.join(dest, 'node_modules');
  fs.mkdirSync(path.join(nm, '@fd'), { recursive: true });
  for (const entry of fs.readdirSync(path.join(ROOT, 'node_modules'))) {
    if (entry.startsWith('.') && entry !== '.bin') continue;
    if (entry === '@fd') continue;
    fs.symlinkSync(path.join(ROOT, 'node_modules', entry), path.join(nm, entry));
  }
  for (const dir of workspaceDirs(dest)) {
    const name = (JSON.parse(fs.readFileSync(path.join(dest, dir, 'package.json'), 'utf8')) as { name: string }).name;
    if (name.startsWith('@fd/')) fs.symlinkSync(path.join(dest, dir), path.join(nm, '@fd', name.slice('@fd/'.length)));
  }
}

/** Unlinks the copy's links before removing it, so nothing follows a link into the real node_modules. */
function removeCopy(dest: string): void {
  const nm = path.join(dest, 'node_modules');
  if (fs.existsSync(nm)) {
    for (const entry of fs.readdirSync(nm)) {
      const p = path.join(nm, entry);
      if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p);
      else if (entry === '@fd') for (const link of fs.readdirSync(p)) fs.unlinkSync(path.join(p, link));
    }
  }
  fs.rmSync(dest, { recursive: true, force: true });
}

function runInCopy(dest: string, label: string, args: string[]): boolean {
  console.log(`\n=== check:boundary --full: ${label} (in the copy) ===`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CLOUDFLARE_') && key !== 'FD_STATE_DIR'));
  const result = spawnSync('npm', args, { cwd: dest, stdio: 'inherit', env });
  return result.status === 0;
}

/**
 * Proves the self-hosted build stands without apps/cloud: runs its typecheck, tests and build in a copy without it. The copy
 * lives in the OS temp dir, not under node_modules: Vite treats any path under node_modules as a dependency, so the copy's own
 * .tsx files would be compiled without the project's JSX settings (the sign-in pages then answer 500).
 */
export function runFull(): boolean {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-boundary-'));
  try {
    copyRepo(dest);
    linkModules(dest);
    ensureDevVars(dest); // .dev.vars is git-ignored, so the copy gets a fresh one (the tests inject their own SESSION_KEY)
    return (
      runInCopy(dest, 'typecheck:self', ['run', 'typecheck:self']) &&
      runInCopy(dest, 'test', ['test']) &&
      runInCopy(dest, 'build:self', ['run', 'build:self'])
    );
  } finally {
    removeCopy(dest);
  }
}

function main(): void {
  const violations = findViolations(sourceFiles(['packages', 'apps/self']));
  if (violations.length > 0) {
    for (const v of violations) console.error(`${v.file} imports "${v.specifier}": ${v.reason}.`);
    console.error(`check:boundary: ${violations.length} violation(s).`);
    process.exit(1);
  }
  console.log('check:boundary: no packages/** or apps/self import crosses the boundary.');
  if (process.argv.includes('--full')) {
    if (!runFull()) {
      console.error('check:boundary --full: the self-hosted build does not stand without apps/cloud (see the step above).');
      process.exit(1);
    }
    console.log('check:boundary --full: the self-hosted typecheck, tests and build pass without apps/cloud.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
