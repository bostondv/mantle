// Budgets from the plan: first screen <= 35 KB gzipped JS (entry chunk), every lazy chunk <= 15 KB, CSS <= 40 KB.
// Run `npm run build` first. One entry per built file so each lazy chunk is checked on its own.
// Gzip size only: `running: false` skips @size-limit/time (headless Chrome run-time), which crashes here.
import fs from 'node:fs';
import path from 'node:path';

// The entry's build: apps/cloud where it exists, else the self-hosted one (under core/ when the core is a submodule). The same rule as
// scripts/lib/layout.ts, which this plain-JS config cannot import; FD_ENTRY=apps/self picks the self-hosted one in the monorepo.
const entryPath = process.env.FD_ENTRY || (fs.existsSync('apps/cloud') ? 'apps/cloud' : 'apps/self');
const base = entryPath === 'apps/cloud' ? '' : fs.existsSync('core/packages/core') ? 'core/' : '';
const dir = `${base}${entryPath}/dist/client/assets`;
const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
const entry = (name, file, limit) => ({ name, path: path.join(dir, file), limit, gzip: true, running: false });

export default [
  ...files.filter((f) => /^index-.*\.js$/.test(f)).map((f) => entry('first screen JS', f, '35 KB')),
  // the /welcome wizard is its own entry (apps/cloud/welcome.html): its entry chunk is its first screen (the self-hosted build has none)
  ...files.filter((f) => /^welcome-.*\.js$/.test(f)).map((f) => entry('welcome wizard JS', f, '35 KB')),
  ...files.filter((f) => f.endsWith('.js') && !/^(index|welcome)-/.test(f)).map((f) => entry(`lazy chunk ${f}`, f, '15 KB')),
  ...files.filter((f) => f.endsWith('.css')).map((f) => entry('CSS', f, '40 KB')),
];
