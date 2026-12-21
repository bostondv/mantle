// App icons from the mantle app icon (design/brand/mantle/mantle-app-icon-terracotta.svg: the cantilevered m on Kiln Terracotta),
// written into packages/core/web/public:
//   favicon.svg (rounded square), favicon-32.png, apple-touch-icon.png (180, full bleed: iOS rounds it),
//   icon-192.png, icon-512.png (rounded), icon-maskable-512.png (full bleed, the m inside the 80% safe zone).
// Run with `npm run app-icons`. The PNGs and favicon.svg are committed; re-run after the brand icon changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'packages/core/web/public');
const master = fs.readFileSync(path.join(root, 'design/brand/mantle/mantle-app-icon-terracotta.svg'), 'utf8');

// The brand icon is a 256 square with a 56-unit corner radius. The full-bleed versions drop the radius; the maskable one
// also scales the m to 80% about the centre, so the platform's mask never cuts into it.
const rounded = master.replace(/\s*<title\b[^>]*>[\s\S]*?<\/title>/, '');
const fullBleed = rounded.replace(' rx="56"', '');
const maskable = fullBleed.replace(/<path\b[^>]*\/>/, (glyph) => `<g transform="translate(128 128) scale(0.8) translate(-128 -128)">${glyph}</g>`);
if (maskable === fullBleed) throw new Error('mantle-app-icon-terracotta.svg: no glyph path found');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'favicon.svg'), `${rounded.trim()}\n`);

async function png(svg: string, size: number, file: string) {
  // render at a density that keeps the edges crisp at every size, then scale down
  await sharp(Buffer.from(svg), { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(outDir, file));
  console.log(`${file} ${size}x${size}`);
}

await png(rounded, 32, 'favicon-32.png');
await png(fullBleed, 180, 'apple-touch-icon.png');
await png(rounded, 192, 'icon-192.png');
await png(rounded, 512, 'icon-512.png');
await png(maskable, 512, 'icon-maskable-512.png');
