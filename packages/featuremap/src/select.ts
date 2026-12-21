import { execFileSync } from 'node:child_process';
import { matchesAny } from './glob.ts';
import type { Feature } from './types.ts';

const segRe = (seg: string) => new RegExp('^' + seg.split('*').map((s) => s.replace(/[.+^$()|[\]\\{}?]/g, '\\$&')).join('[^.]*') + '$');

/**
 * Does `pattern` select `id`? A pattern matches when its dot-separated segments match the first segments of the id, so
 * `meals` selects `meals` and every `meals.*` descendant, `meals.add-*` selects `meals.add-menu` (and its children). `*` inside
 * a segment is a wildcard for that segment only; a lone `*` pattern selects everything.
 */
export function matchId(pattern: string, id: string): boolean {
  if (pattern === '*') return true;
  const p = pattern.split('.');
  const s = id.split('.');
  if (p.length > s.length) return false;
  return p.every((seg, i) => segRe(seg).test(s[i]!));
}

export const splitPatterns = (patterns: string | string[] | undefined): string[] =>
  [patterns ?? []].flat().flatMap((p) => p.split(',')).map((p) => p.trim()).filter(Boolean);

export interface ChangedSelection {
  features: Feature[];
  /** a shared file changed: everything is selected */
  all: boolean;
  /** the changed files that matched the shared globs */
  shared: string[];
  files: string[];
}

/** Features whose `owns` match a changed file; a changed shared file selects all. */
export function selectChanged(features: Feature[], files: string[], sharedGlobs: string[] = []): ChangedSelection {
  const shared = files.filter((f) => matchesAny(sharedGlobs, f));
  if (shared.length) return { features, all: true, shared, files };
  return { features: features.filter((f) => files.some((file) => matchesAny(f.owns, file))), all: false, shared: [], files };
}

/**
 * Select features by id patterns (comma-separated string or list) and/or changed files. No patterns and no changedFiles = all.
 * Both given = the features that match the patterns AND are affected by the change.
 */
export function select(features: Feature[], patterns?: string | string[], opts: { changedFiles?: string[]; sharedGlobs?: string[] } = {}): Feature[] {
  const pats = splitPatterns(patterns);
  let out = features;
  if (pats.length) out = out.filter((f) => pats.some((p) => matchId(p, f.id)));
  if (opts.changedFiles) {
    const ids = new Set(selectChanged(features, opts.changedFiles, opts.sharedGlobs).features.map((f) => f.id));
    out = out.filter((f) => ids.has(f.id));
  }
  return out;
}

/** Patterns that select nothing (typos), for a clear error. */
export const unmatchedPatterns = (features: Feature[], patterns: string[]): string[] => patterns.filter((p) => !features.some((f) => matchId(p, f.id)));

const git = (cwd: string, args: string[]): string => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

/**
 * Files changed since the merge-base with the main branch (origin/main when it exists, else main), plus the working tree
 * (staged, unstaged and untracked). On main itself that is the unpushed commits plus local edits.
 */
export function changedFiles(cwd: string, extraRoots: string[] = []): string[] {
  return [...new Set([cwd, ...extraRoots].flatMap(changedIn))];
}

function changedIn(cwd: string): string[] {
  const base = ['origin/main', 'main'].find((b) => git(cwd, ['rev-parse', '--verify', '--quiet', b]));
  const mergeBase = base ? git(cwd, ['merge-base', 'HEAD', base]) : '';
  const lines = [
    ...(mergeBase ? git(cwd, ['diff', '--name-only', mergeBase]).split('\n') : []),
    ...git(cwd, ['diff', '--name-only', 'HEAD']).split('\n'),
    ...git(cwd, ['ls-files', '--others', '--exclude-standard']).split('\n'),
  ];
  return [...new Set(lines.filter(Boolean))];
}

/** All files the project has (tracked + untracked, not ignored), repo-relative. */
export function projectFiles(cwd: string, extraRoots: string[] = []): string[] {
  const own = (dir: string) => git(dir, ['ls-files', '--cached', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  return [...new Set([cwd, ...extraRoots].flatMap(own))];
}
