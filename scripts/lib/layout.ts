/**
 * Where things live, for the scripts, the e2e harness and the configs. The same code runs in three layouts:
 *   monorepo     apps/cloud and the core sit side by side in one repo (ROOT === CORE)
 *   public repo  the core alone: no apps/cloud, only the self-hosted entry (ROOT === CORE)
 *   cloud repo   the private repo with the core as a git submodule at core/ (ROOT is the cloud repo, CORE is ROOT/core)
 * Public code (packages, apps/self, apps/frame, e2e, fixtures, scripts, .dev.vars.example) resolves through CORE. apps/cloud, its
 * dist, node_modules, .dev.vars, .wrangler and the test results resolve through ROOT, the repo whose package.json you ran npm in.
 * Pure: the constants at the bottom are the only reads of the process; layout.test.ts feeds the functions temp folders.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type EntryPath = 'apps/cloud' | 'apps/self';
/** The npm scripts that exist once per entry (`dev` and `dev:self`). */
export type EntryScript = 'dev' | 'build' | 'preview' | 'db:reset' | 'db:seed';

export interface Layout {
  /** The consuming repo: where package.json, node_modules, .dev.vars, .wrangler and test-results are. */
  root: string;
  /** The public code: ROOT/core when it is a submodule, else ROOT. */
  core: string;
  /** The entry the gates run against, as a path under its repo: apps/cloud, or apps/self. */
  entry: EntryPath;
  /** Absolute: apps/cloud lives under ROOT, apps/self under CORE. */
  entryDir: string;
  isCloud: boolean;
  /** The Worker's name, which is also the folder its build lands in (<entryDir>/dist/<workerName>). */
  workerName: string;
  rootPath: (...parts: string[]) => string;
  corePath: (...parts: string[]) => string;
  /** The npm script that does `name` for this entry: the hosted entry has the bare name, the self-hosted one `<name>:self`. */
  script: (name: EntryScript) => string;
}

const hasWorkspaces = (dir: string): boolean => {
  try {
    return Array.isArray(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).workspaces);
  } catch {
    return false;
  }
};

/** The consuming repo's root: FD_ROOT, else the nearest folder from `cwd` up whose package.json has `workspaces`, else `fallback`. */
export function findRoot(cwd: string, fallback: string, env: Record<string, string | undefined> = {}): string {
  if (env.FD_ROOT) return path.resolve(env.FD_ROOT);
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (hasWorkspaces(dir)) return dir;
    if (path.dirname(dir) === dir) return fallback;
  }
}

/** The layout of the repo at `root`. FD_ENTRY (apps/cloud or apps/self) picks the entry; default: the hosted one when it exists. */
export function resolveLayout(root: string, env: Record<string, string | undefined> = {}): Layout {
  const core = fs.existsSync(path.join(root, 'core/packages/core')) ? path.join(root, 'core') : root;
  const hasCloud = fs.existsSync(path.join(root, 'apps/cloud'));
  const wanted = env.FD_ENTRY || (hasCloud ? 'apps/cloud' : 'apps/self');
  if (wanted !== 'apps/cloud' && wanted !== 'apps/self') throw new Error(`FD_ENTRY is apps/cloud or apps/self, not ${wanted}`);
  if (wanted === 'apps/cloud' && !hasCloud) throw new Error(`FD_ENTRY=apps/cloud, but there is no apps/cloud under ${root}`);
  const isCloud = wanted === 'apps/cloud';
  return {
    root,
    core,
    entry: wanted,
    entryDir: path.join(isCloud ? root : core, wanted),
    isCloud,
    workerName: isCloud ? 'mantle' : 'mantle-self',
    rootPath: (...parts) => path.join(root, ...parts),
    corePath: (...parts) => path.join(core, ...parts),
    script: (name) => (isCloud ? name : `${name}:self`),
  };
}

/** The layout for this process. A script run by a path outside any repo falls back to the repo this file is in. */
export const layout: Layout = resolveLayout(findRoot(process.cwd(), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), process.env), process.env);

export const ROOT = layout.root;
export const CORE = layout.core;
export const ENTRY = layout.entry;
export const entryDir = layout.entryDir;
export const isCloud = layout.isCloud;
export const rootPath = layout.rootPath;
export const corePath = layout.corePath;
