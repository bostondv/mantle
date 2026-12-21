/**
 * Generates the seed's WebP images from fixtures/photos.json and fixtures/recipes.json:
 *   npx tsx scripts/make-images.ts
 * Writes fixtures/photos/{display,thumb}/<id>.webp for every photo and fixtures/photos/<photo_key> for every
 * recipe with a photo_key. No image carries text: most are plain gradient art, and the ones in ART are design
 * illustrations from design/brand/assets, rasterized with their text removed. Output is deterministic.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { PhotosFixture, RecipesFixture } from '../fixtures/types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'fixtures');
const OUT = path.join(FIX, 'photos');
const ART_DIR = path.join(ROOT, 'design', 'brand', 'assets');
const WEBP = { quality: 55, effort: 4 };

/**
 * Photo ids and recipe ids that use a design illustration (file name in design/brand/assets) instead of generated art.
 * fit: 'cover' crops to fill the frame; 'pad' keeps the whole illustration and continues its edges to fill the rest.
 */
const ART: Record<string, { svg: string; fit: 'cover' | 'pad' }> = {
  'rcp-fajitas': { svg: 'fajitas', fit: 'pad' }, // recipe photo
  'ede3246c127b3bfe': { svg: 'autumn-walk', fit: 'cover' }, // the On this day memory photo (display and thumb)
};

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** Gradient art with a soft light and a hill; the label only picks the colours, nothing is drawn as text. */
export function placeholderSvg(label: string, w: number, h: number): string {
  const n = hash(label);
  const h1 = n % 360;
  const h2 = (h1 + 40 + (n >> 9) % 60) % 360;
  const cx1 = 10 + ((n >> 3) % 60), cy1 = 10 + ((n >> 7) % 50);
  const r = Math.round(Math.max(w, h) * 0.35);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1},70%,68%)"/><stop offset="1" stop-color="hsl(${h2},65%,42%)"/></linearGradient>
<radialGradient id="o" cx="${cx1}%" cy="${cy1}%" r="60%"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<rect width="${w}" height="${h}" fill="url(#o)"/>
<circle cx="${Math.round(w * 0.82)}" cy="${Math.round(h * 0.2)}" r="${r / 4}" fill="#fff" fill-opacity=".18"/>
<path d="M0 ${Math.round(h * 0.78)} Q ${w * 0.3} ${Math.round(h * 0.6)} ${w * 0.6} ${Math.round(h * 0.76)} T ${w} ${Math.round(h * 0.7)} V ${h} H 0 Z" fill="#000" fill-opacity=".16"/>
</svg>`;
}

function write(file: string, buf: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}

async function render(svg: string, file: string, resize?: { width: number; height: number }): Promise<void> {
  let img = sharp(Buffer.from(svg));
  if (resize) img = img.resize(resize.width, resize.height, { fit: 'inside' });
  write(file, await img.webp(WEBP).toBuffer());
}

/** A design illustration at w x h, with its text stripped and rasterized at the output scale (see ART for fit). */
async function art(name: string, fit: 'cover' | 'pad', w: number, h: number): Promise<Buffer> {
  const raw = fs.readFileSync(path.join(ART_DIR, `${name}.svg`), 'utf8');
  const svg = raw.replace(/<text\b[\s\S]*?<\/text>/g, '').replace(/<tspan\b[\s\S]*?<\/tspan>/g, '');
  if (/<text\b|<tspan\b/.test(svg)) throw new Error(`${name}.svg: text left after stripping`);
  const vb = /viewBox="([^"]+)"/.exec(svg)?.[1]?.trim().split(/[\s,]+/).map(Number) ?? [];
  const vw = vb[2] ?? 0, vh = vb[3] ?? 0;
  if (!(vw > 0 && vh > 0)) throw new Error(`${name}.svg: no viewBox`);
  const scale = fit === 'cover' ? Math.max(w / vw, h / vh) : Math.min(w / vw, h / vh);
  const img = sharp(Buffer.from(svg), { density: 72 * scale });
  if (fit === 'cover') return img.resize(w, h, { fit: 'cover' }).webp(WEBP).toBuffer();
  const { data, info } = await img.resize(w, h, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
  const top = Math.floor((h - info.height) / 2), left = Math.floor((w - info.width) / 2);
  return sharp(data)
    .extend({ top, bottom: h - info.height - top, left, right: w - info.width - left, extendWith: 'copy' })
    .webp(WEBP)
    .toBuffer();
}

async function main(): Promise<void> {
  const photos = JSON.parse(fs.readFileSync(path.join(FIX, 'photos.json'), 'utf8')) as PhotosFixture;
  const recipes = JSON.parse(fs.readFileSync(path.join(FIX, 'recipes.json'), 'utf8')) as RecipesFixture;
  let count = 0;
  for (const p of photos.photos) {
    const file = path.join(OUT, p.display_key);
    const thumb = path.join(OUT, p.thumb_key);
    const design = ART[p.id];
    if (design) {
      const display = await art(design.svg, design.fit, p.width, p.height);
      write(file, display);
      write(thumb, await sharp(display).resize(400, 400, { fit: 'inside' }).webp(WEBP).toBuffer());
    } else {
      const svg = placeholderSvg(p.label, p.width, p.height);
      await render(svg, file);
      await render(svg, thumb, { width: 400, height: 400 });
    }
    count += 2;
  }
  for (const r of recipes.recipes) {
    if (!r.photo_key) continue;
    const file = path.join(OUT, r.photo_key);
    const design = ART[r.id];
    if (design) write(file, await art(design.svg, design.fit, 1200, 900));
    else await render(placeholderSvg(r.title, 1200, 900), file);
    count++;
  }
  let bytes = 0;
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else bytes += fs.statSync(f).size;
    }
  };
  walk(OUT);
  console.log(`wrote ${count} images, ${(bytes / 1024).toFixed(0)} KB total in fixtures/photos`);
}

await main();
