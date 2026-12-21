// Renders the brand exports (PNG + SVG) from the master marks in design/brand/mantle/. Each export is one entry in EXPORTS:
// add an entry for a new asset (store icons, social cards, email headers) and run `npm run brand:export`. The output folder
// is design/brand/mantle/exports/<group>/; its README says where each file is used. Rendering uses Playwright's Chromium.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKS = path.join(ROOT, 'design/brand/mantle');
const OUT = path.join(MARKS, 'exports');

/** Brand colours (design/DESIGN.md). */
export const COLOURS = { terracotta: '#AB4929', ink: '#1E1B18', cream: '#F7F4EC', linen: '#F2EDE3' } as const;

interface Export {
  /** Path under exports/, without extension: writes <file>.png and <file>.svg. */
  file: string;
  width: number;
  height: number;
  /** A colour fills the canvas edge to edge (safe for circle crops); `transparent` leaves it clear. */
  background: string;
  /** Master mark file in design/brand/mantle/ (its single path is recoloured with `colour`). */
  mark: string;
  colour: string;
  /** Space around the mark's tight bounds, as a fraction of the canvas's shorter side. */
  padding: number;
}

export const EXPORTS: Export[] = [
  // Google OAuth consent screen: square, 120x120, under 1 MB.
  { file: 'google/mantle-oauth-logo-120', width: 120, height: 120, background: COLOURS.terracotta, mark: 'mantle-monogram-cream.svg', colour: COLOURS.cream, padding: 0.2 },
  // Stripe branding: icon (square, at least 128 px; shown in a circle in places, so the mark keeps clear of the corners).
  { file: 'stripe/mantle-stripe-icon-512', width: 512, height: 512, background: COLOURS.terracotta, mark: 'mantle-monogram-cream.svg', colour: COLOURS.cream, padding: 0.24 },
  // Stripe branding: logo (wide, transparent; ink for light Checkout pages, cream for dark).
  { file: 'stripe/mantle-stripe-logo-ink', width: 1200, height: 400, background: 'transparent', mark: 'mantle-wordmark-ink.svg', colour: COLOURS.ink, padding: 0.12 },
  { file: 'stripe/mantle-stripe-logo-cream', width: 1200, height: 400, background: 'transparent', mark: 'mantle-wordmark-cream.svg', colour: COLOURS.cream, padding: 0.12 },
];

/** The first <path> of a master mark: its d and fill-rule. */
function readMark(file: string): { d: string; fillRule: string | null } {
  const svg = fs.readFileSync(path.join(MARKS, file), 'utf8');
  const d = /<path[^>]*\sd="([^"]+)"/.exec(svg)?.[1];
  if (!d) throw new Error(`${file}: no path`);
  return { d, fillRule: /fill-rule="([^"]+)"/.exec(svg)?.[1] ?? null };
}

async function main(): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const e of EXPORTS) {
      const { d, fillRule } = readMark(e.mark);
      // tight bounds of the mark, measured in the browser
      await page.setContent(`<svg xmlns="http://www.w3.org/2000/svg"><path id="p" d="${d}"/></svg>`);
      const box = await page.evaluate(() => {
        const b = (document.getElementById('p') as unknown as SVGGraphicsElement).getBBox();
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      });
      const pad = Math.min(e.width, e.height) * e.padding;
      const scale = Math.min((e.width - 2 * pad) / box.w, (e.height - 2 * pad) / box.h);
      const tx = (e.width - box.w * scale) / 2 - box.x * scale;
      const ty = (e.height - box.h * scale) / 2 - box.y * scale;
      const r = (n: number) => Math.round(n * 1000) / 1000;
      const svg = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${e.width} ${e.height}" width="${e.width}" height="${e.height}">`,
        e.background === 'transparent' ? '' : `  <rect width="${e.width}" height="${e.height}" fill="${e.background}"/>`,
        `  <path transform="translate(${r(tx)} ${r(ty)}) scale(${r(scale)})" fill="${e.colour}"${fillRule ? ` fill-rule="${fillRule}"` : ''} d="${d}"/>`,
        '</svg>',
        '',
      ]
        .filter((line) => line !== '')
        .join('\n');
      const target = path.join(OUT, e.file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(`${target}.svg`, `${svg}\n`);
      await page.setViewportSize({ width: e.width, height: e.height });
      await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`);
      await page.screenshot({ path: `${target}.png`, omitBackground: e.background === 'transparent', clip: { x: 0, y: 0, width: e.width, height: e.height } });
      const kb = (fs.statSync(`${target}.png`).size / 1024).toFixed(1);
      console.log(`${path.relative(ROOT, target)}.png  ${e.width}x${e.height}  ${kb} KB`);
    }
  } finally {
    await browser.close();
  }
}

await main();
