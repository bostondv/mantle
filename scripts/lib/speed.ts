/**
 * What a change can affect, so `npm run verify` can leave slow steps out when it cannot: `appFiles` decides e2e,
 * `speedFiles` decides quality. Both lists name what cannot matter: anything else counts, so a new folder is checked
 * until someone says otherwise.
 */
import { execFileSync } from 'node:child_process';

/** Never reaches the app the browser tests drive. apps/frame and apps/mobile are native shells with their own checks. */
const NOT_APP = [
  /\.(md|test\.ts)$/,
  /^(docs|\.github|\.githooks|apps\/(frame|mobile))\//,
  /(^|\/)test\//,
  /^scripts\/(?!quality|e2e|local-build|seed|chrome113|lib\/)/,
  /^apps\/cloud\/scripts\//,
];

/** Part of the app or its tests, but cannot make it slower. The quality suite's own files always count. */
const NO_SPEED = [
  /^(?!e2e\/quality\/).*\.spec\.ts$/,
  /^apps\/cloud\/e2e\//,
  /^packages\/core\/worker\/src\/(auth|backup|entitlements|front|google|jobs|mcp|providers)\//,
];

const except = (files: string[], lists: RegExp[]): string[] => files.filter((f) => !lists.some((r) => r.test(f)));

export const appFiles = (files: string[]): string[] => except(files, NOT_APP);

export const speedFiles = (files: string[]): string[] => except(files, [...NOT_APP, ...NO_SPEED]);

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const lines = (text: string) => text.split('\n').filter(Boolean);
const diff = (cwd: string, base: string) => [...lines(git(cwd, 'diff', '--name-only', base)), ...lines(git(cwd, 'ls-files', '--others', '--exclude-standard'))];

/** The commit changes are measured from: what is live (the `deployed` tag the ship job moves), else origin/main. Null if git cannot say. */
export function liveBase(root: string): string | null {
  try {
    return git(root, 'rev-parse', '--verify', '--quiet', 'refs/tags/deployed^{commit}');
  } catch {
    try {
      return git(root, 'merge-base', 'HEAD', 'origin/main');
    } catch {
      return null;
    }
  }
}

/**
 * Files changed since liveBase(). In a repo that carries the core as a submodule, the core's own files are listed too.
 * Null when git cannot say or nothing changed: then measure.
 */
export function filesSinceLive(root: string, core: string): string[] | null {
  try {
    const base = liveBase(root);
    if (!base) return null;
    let files = diff(root, base);
    if (core !== root) files = [...files.filter((f) => f !== 'core'), ...diff(core, git(root, 'rev-parse', `${base}:core`))];
    return files.length ? files : null;
  } catch {
    return null;
  }
}
