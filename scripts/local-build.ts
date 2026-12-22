/**
 * The local production build: `CLOUDFLARE_ENV=local npm run build` (mocks, fixed clock) with .dev.vars copied back in, so
 * `vite preview` can serve it. `npm run verify` builds it once (its build-local step) and the e2e and quality gates reuse it
 * (E2E_TARGET=prod, QUALITY_SKIP_BUILD=1). The production build (`npm run build`) replaces it in the entry's dist.
 * The entry is the hosted one (apps/cloud) where it exists, else the self-hosted one (layout.ts; FD_ENTRY picks).
 */
import fs from 'node:fs';
import path from 'node:path';
import { layout, ROOT } from './lib/layout.ts';

/** The Cloudflare Vite plugin names the folder after the Worker, with _ for -. */
export const LOCAL_BUILD_DIR = path.join(layout.entryDir, 'dist', layout.workerName.replaceAll('-', '_'));
/** Where the build lands, from the repo root: apps/cloud/dist/mantle (or <core>/apps/self/dist/mantle_self). */
const BUILD_REL = path.relative(ROOT, LOCAL_BUILD_DIR);
const DIST_REL = path.relative(ROOT, path.dirname(LOCAL_BUILD_DIR));

/** The command that makes the local build and puts .dev.vars back (the build strips it from dist; the Worker needs SESSION_KEY from it). */
export const LOCAL_BUILD_COMMAND = `CLOUDFLARE_ENV=local npm run ${layout.script('build')} && cp .dev.vars ${BUILD_REL}/.dev.vars`;

/** Throws unless the entry's dist holds the local build and its .dev.vars. */
export function assertLocalBuild(): void {
  const fix = `Build it first: ${LOCAL_BUILD_COMMAND}`;
  const config = path.join(LOCAL_BUILD_DIR, 'wrangler.json');
  if (!fs.existsSync(config)) throw new Error(`No build in ${DIST_REL} for the gates to serve. ${fix}`);
  const env = JSON.parse(fs.readFileSync(config, 'utf8')).vars?.ENV;
  if (env !== 'local') throw new Error(`${DIST_REL} holds a build for ENV=${env}, not the local one the gates serve (mocks). ${fix}`);
  if (!fs.existsSync(path.join(LOCAL_BUILD_DIR, '.dev.vars'))) throw new Error(`${BUILD_REL}/.dev.vars is missing. ${fix}`);
}
