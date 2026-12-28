/**
 * Whether a change can make the app slower, so `npm run verify` can leave the timed journeys out when it cannot.
 * The list says what cannot: anything not on it counts, so a new folder is measured until someone says otherwise.
 */
import { execFileSync } from 'node:child_process';

const NO_SPEED = [
  /\.(md|spec\.ts|test\.ts)$/,
  /^(docs|\.github|\.githooks|apps\/frame)\//,
  /(^|\/)test\//,
  /^scripts\/(?!quality|local-build|seed|lib\/speed)/,
  /^apps\/cloud\/(scripts|e2e)\//,
  /^packages\/core\/worker\/src\/(auth|backup|entitlements|front|google|jobs|mcp|providers)\//,
];

export const speedFiles = (files: string[]): string[] => files.filter((f) => !NO_SPEED.some((r) => r.test(f)));

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const lines = (text: string) => text.split('\n').filter(Boolean);
const diff = (cwd: string, base: string) => [...lines(git(cwd, 'diff', '--name-only', base)), ...lines(git(cwd, 'ls-files', '--others', '--exclude-standard'))];

/**
 * Files changed since what is live (the `deployed` tag the ship job moves), else since origin/main. In a repo that carries the
 * core as a submodule, the core's own files are listed too. Null when git cannot say or nothing changed: then measure.
 */
export function filesSinceLive(root: string, core: string): string[] | null {
  try {
    let base: string;
    try {
      base = git(root, 'rev-parse', '--verify', '--quiet', 'refs/tags/deployed^{commit}');
    } catch {
      base = git(root, 'merge-base', 'HEAD', 'origin/main');
    }
    let files = diff(root, base);
    if (core !== root) files = [...files.filter((f) => f !== 'core'), ...diff(core, git(root, 'rev-parse', `${base}:core`))];
    return files.length ? files : null;
  } catch {
    return null;
  }
}
