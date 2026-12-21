// Builds public/icons.svg: one <symbol id="i-NAME"> per Lucide icon listed in src/icons.ts.
// Run by `npm run dev` / `npm run build` (root scripts) or `npm run icons -w @fd/web`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '../src/icons.ts'), 'utf8');
const listing = src.match(/ICONS\s*=\s*\[([\s\S]*?)\]\s*as const/);
if (!listing) throw new Error('src/icons.ts: could not find `ICONS = [ ... ] as const`');
const names = [...listing[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
// the nearest node_modules above this file: the repo's own, or the host repo's when the core is its submodule
const modules = (() => {
  for (let d = here; path.dirname(d) !== d; d = path.dirname(d)) if (fs.existsSync(path.join(d, 'node_modules/lucide-static/icons'))) return path.join(d, 'node_modules');
  throw new Error('lucide-static is not installed: run npm install');
})();
const dir = path.join(modules, 'lucide-static/icons');

const symbols = [...new Set(names)].sort().map((name) => {
  const file = path.join(dir, `${name}.svg`);
  if (!fs.existsSync(file)) throw new Error(`Unknown Lucide icon "${name}" (packages/core/web/src/icons.ts)`);
  const inner = fs
    .readFileSync(file, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `<symbol id="i-${name}" viewBox="0 0 24 24">${inner}</symbol>`;
});

const out = `<svg xmlns="http://www.w3.org/2000/svg">${symbols.join('')}</svg>\n`;
fs.mkdirSync(path.join(here, '../public'), { recursive: true });
fs.writeFileSync(path.join(here, '../public/icons.svg'), out);
console.log(`icons.svg: ${symbols.length} icons, ${out.length} bytes`);
