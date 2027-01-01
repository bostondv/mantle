/**
 * Which trees already passed `npm run verify`, so the same code is not gated twice (by verify itself, the deploy job or the
 * pre-push hook). A tree is the content of the repo and of its core, committed or not (ignored files aside), plus the local
 * settings the checks read. So it survives a commit, and any later edit makes a new one.
 * The record is per machine (~/.local/state/mantle/verified.json), shared by every checkout on it.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Pass {
  key: string;
  /** e2e and quality ran in full (VERIFY_ALL, or nothing to compare with) */
  all: boolean;
  /** else they covered what changed since this commit */
  base: string | null;
  at: string;
}

const KEEP = 100;
/** Written by a quality run, so never part of the tree while uncommitted. */
const RUN_OUTPUT = 'docs/quality/results';

export const recordFile = (env: Record<string, string | undefined> = process.env): string =>
  path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'mantle/verified.json');

/** git in `cwd`'s own repo: a hook's GIT_DIR and the like would point the core's commands at the outer one. */
const git = (cwd: string, args: string[], index?: string): string => {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[name];
  if (index) env.GIT_INDEX_FILE = index;
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
};

/** The tree of `rev`, or of the working folder when rev is null. A submodule at core/ is left out: its own tree is hashed. */
function treeOf(repo: string, rev: string | null, withoutCore: boolean): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verified-'));
  const index = path.join(dir, 'index');
  try {
    if (rev) git(repo, ['read-tree', rev], index);
    else {
      fs.copyFileSync(path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'index'])), index);
      git(repo, ['add', '-A', '--', '.', `:(exclude)${RUN_OUTPUT}`], index);
    }
    if (withoutCore) git(repo, ['update-index', '--force-remove', 'core'], index);
    return git(repo, ['write-tree'], index);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const read = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** The gitignored inputs of the checks: the installed packages, the personal terms, which local variables exist, Node, the entry. */
function localSettings(root: string, env: Record<string, string | undefined>): string[] {
  const names = read(path.join(root, '.dev.vars')).split('\n').map((l) => l.split('=')[0]!.trim()).filter((n) => n && !n.startsWith('#'));
  return [
    process.versions.node.split('.')[0]!,
    env.FD_ENTRY ?? '',
    env.PII_TERMS ?? '',
    read(path.join(root, '.pii.local')),
    names.sort().join(),
    read(path.join(root, 'node_modules/.pnpm/lock.yaml')),
  ];
}

/** The key of what is checked out at `root` (rev null), or of a commit of it. `core` is root itself outside the cloud repo. */
export function treeKey(root: string, core: string, rev: string | null = null, env: Record<string, string | undefined> = process.env): string {
  const nested = path.resolve(core) !== path.resolve(root);
  const trees = [treeOf(root, rev, nested)];
  if (nested) trees.push(treeOf(core, rev && git(root, ['rev-parse', `${rev}:core`]), false));
  return createHash('sha256').update(JSON.stringify([...trees, ...localSettings(root, env)])).digest('hex');
}

export function passes(file = recordFile()): Pass[] {
  try {
    const list: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? (list as Pass[]) : [];
  } catch {
    return [];
  }
}

export function record(pass: Pass, file = recordFile()): void {
  const list = [pass, ...passes(file).filter((p) => p.key !== pass.key || p.base !== pass.base || p.all !== pass.all)].slice(0, KEEP);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(list, null, 1));
  fs.renameSync(`${file}.${process.pid}`, file);
}

const isAncestor = (root: string, a: string, b: string): boolean => {
  try {
    git(root, ['merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
};

/**
 * The recorded pass that covers this run, if any. `need.all` wants a full run. Otherwise the recorded run must have covered at
 * least the changes this one would: everything, or since a commit at or before this run's base.
 */
export function covering(root: string, key: string, need: { all: boolean; base: string | null }, file = recordFile()): Pass | undefined {
  return passes(file).find((p) => p.key === key && (p.all || (!need.all && !!p.base && !!need.base && isAncestor(root, p.base, need.base))));
}
