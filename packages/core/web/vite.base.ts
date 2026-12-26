import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import preact from '@preact/preset-vite';
import browserslist from 'browserslist';
import { browserslistToTargets, Features } from 'lightningcss';
import { defineConfig } from 'vite';

// The Vite config both entries share (apps/self, apps/cloud). Each entry calls appConfig with its own folder, wrangler config and
// local state folder; everything that is the same for every entry lives here.
const here = path.dirname(fileURLToPath(import.meta.url)); // packages/core/web
const coreRoot = path.resolve(here, '../../..');

/**
 * The repo whose `.wrangler` holds the local state: the nearest folder from the working folder up whose package.json has `workspaces`
 * (where npm runs), else the core. These differ when the core is a submodule (core/) of a private repo, whose state, `.dev.vars` and
 * seed scripts live at its root. The same rule as scripts/lib/layout.ts, which a package of this project cannot import.
 */
function repoRoot(): string {
  if (process.env.FD_ROOT) return path.resolve(process.env.FD_ROOT);
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    try {
      if (Array.isArray(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).workspaces)) return dir;
    } catch {
      // no package.json here
    }
    if (path.dirname(dir) === dir) return coreRoot;
  }
}
const repo = repoRoot();

// The icon sprite's URL carries its content hash, so a new sprite is never served from an old cache
// (the service worker caches it cache-first). `npm run icons` writes public/icons.svg before dev and build.
const spriteFile = path.join(here, 'public/icons.svg');
const spriteVersion = fs.existsSync(spriteFile)
  ? createHash('sha256').update(fs.readFileSync(spriteFile)).digest('hex').slice(0, 10)
  : 'dev';

// The frame's Android WebView is Chrome 106: both esbuild and Lightning CSS target it.
const targets = browserslistToTargets(browserslist('chrome >= 106'));

/**
 * A new connection for every request from the local dev and preview server to the local Worker. Reused ones are now and then
 * closed by the Worker just as the next request goes out (`fetch failed`, ECONNRESET), which failed browser tests at random.
 */
function noConnectionReuse(): void {
  const fromMiniflare = createRequire(createRequire(import.meta.url).resolve('miniflare'));
  const undici = fromMiniflare('undici') as { Pool: (new (origin: unknown, options?: object) => object) & { fresh?: true } };
  const Pool = undici.Pool;
  if (Pool.fresh) return;
  undici.Pool = class extends Pool {
    static override fresh = true as const;
    constructor(origin: unknown, options?: object) {
      super(origin, { ...options, pipelining: 0 });
    }
  };
}

export interface AppConfigOptions {
  /** The entry's folder: Vite's root (its index.html and src/main.tsx), and where dist/ is built. */
  appDir: string;
  /** The entry's wrangler.jsonc. */
  configPath: string;
  /** The local D1/R2/KV state folder, relative to the repo root (default .wrangler/state, the hosted entry's). `npm run dev` and the --local commands share it. */
  stateDir?: string;
}

export function appConfig({ appDir, configPath, stateDir = '.wrangler/state' }: AppConfigOptions) {
  noConnectionReuse();
  return defineConfig({
    root: appDir,
    publicDir: path.join(here, 'public'),
    server: {
      port: Number(process.env.PORT) || 5173,
      strictPort: false,
      host: process.env.HOST || 'localhost',
      // Allow Capacitor iOS (capacitor://localhost) and Android (https://localhost) WebViews in local dev.
      cors: { origin: [/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, 'capacitor://localhost'] },
    },
    preview: { port: Number(process.env.PORT) || 5173 },
    define: { __ICON_SPRITE__: JSON.stringify(`/icons.svg?v=${spriteVersion}`) },
    plugins: [
      preact(),
      cloudflare({
        configPath,
        // share local D1/R2/KV state with `wrangler ... --local` commands (db:migrate, db:seed)
        // FD_STATE_DIR: a private copy of that state (cp -r .wrangler/state), for a second dev server that must not touch the shared one
        persistState: { path: process.env.FD_STATE_DIR ? path.resolve(process.env.FD_STATE_DIR) : path.join(repo, stateDir) },
        // FD_NO_INSPECTOR=1: no Worker debugger port, so test servers started at the same moment don't race for the same one
        ...(process.env.FD_NO_INSPECTOR ? { inspectorPort: false as const } : {}),
      }),
    ],
    css: {
      transformer: 'lightningcss',
      // The wall frame's WebView (DP101, "Chrome 113") rejects #rrggbbaa / #rgba colours outright (CSS.supports is false),
      // so every translucent colour and shadow vanished there. Always write them as rgba().
      lightningcss: { targets, include: Features.HexAlphaColors },
      modules: { localsConvention: 'camelCaseOnly' },
    },
    build: {
      target: 'chrome106',
      cssMinify: 'lightningcss',
      sourcemap: false,
    },
  });
}
