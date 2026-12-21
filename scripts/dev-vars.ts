/**
 * The local secrets file. Makes .dev.vars at the repo root (copied from .dev.vars.example with a fresh SESSION_KEY when missing)
 * and links it next to each entry's wrangler.jsonc that exists here, where the Cloudflare Vite plugin and the Vitest pool read it.
 * Runs on `npm install` (prepare) and before `npm run dev` / `npm run dev:self`. Idempotent: a real .dev.vars file inside an entry is left alone.
 * The repo root is where npm runs; the example file and apps/self are the core's (the same folder, or its core/ submodule).
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveLayout, ROOT } from './lib/layout.ts';

/** The example file with SESSION_KEY set to a new 32-byte key (64 hex characters, as `openssl rand -hex 32` makes). */
export function devVarsFrom(example: string, key: string = randomBytes(32).toString('hex')): string {
  if (!/^SESSION_KEY=/m.test(example)) throw new Error('.dev.vars.example has no SESSION_KEY line');
  return example.replace(/^SESSION_KEY=.*$/m, `SESSION_KEY=${key}`);
}

/** Creates <root>/.dev.vars when missing, then links it into each entry that exists in the repo at <root>. */
export function ensureDevVars(root: string = ROOT): void {
  const { core } = resolveLayout(root);
  const file = path.join(root, '.dev.vars');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, devVarsFrom(fs.readFileSync(path.join(core, '.dev.vars.example'), 'utf8')), { mode: 0o600 });
    console.log('dev-vars: created .dev.vars with a new SESSION_KEY');
  }
  // the entries whose wrangler config reads .dev.vars next to it: apps/cloud under the root, apps/self under the core
  for (const dir of [path.join(root, 'apps/cloud'), path.join(core, 'apps/self')]) {
    if (fs.existsSync(dir)) linkInto(root, dir);
  }
}

function linkInto(root: string, dir: string): void {
  const entry = path.relative(root, dir);
  const link = path.join(dir, '.dev.vars');
  const target = path.relative(dir, path.join(root, '.dev.vars'));
  const existing = lstatOrNull(link);
  if (existing && !existing.isSymbolicLink()) {
    console.warn(`dev-vars: ${entry}/.dev.vars is a file of its own; leaving it alone`);
    return;
  }
  if (existing && fs.readlinkSync(link) === target) return;
  if (existing) fs.unlinkSync(link); // a stale link
  fs.symlinkSync(target, link);
  console.log(`dev-vars: ${entry}/.dev.vars -> ${target}`);
}

function lstatOrNull(file: string): fs.Stats | null {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) ensureDevVars();
