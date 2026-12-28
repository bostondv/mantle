// App icons from the mantle app icon (design/brand/mantle/mantle-app-icon-terracotta.svg: the cantilevered m on Kiln Terracotta),
// written into packages/core/web/public:
//   favicon.svg (rounded square), favicon-32.png, apple-touch-icon.png (180, full bleed: iOS rounds it),
//   icon-192.png, icon-512.png (rounded), icon-maskable-512.png (full bleed, the m inside the 80% safe zone),
//   favicon.ico (32, for what looks only there), and the icon the MCP server announces (worker/src/mcp/icon.ts, 64).
// Run with `npm run app-icons`. The PNGs and favicon.svg are committed; re-run after the brand icon changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'packages/core/web/public');
// the brand file is kept with the hosted repo, which has this one as core/; without it the committed favicon.svg is the source
const brand = path.join(root, '../design/brand/mantle/mantle-app-icon-terracotta.svg');
const master = fs.readFileSync(fs.existsSync(brand) ? brand : path.join(outDir, 'favicon.svg'), 'utf8');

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

// an .ico holding one PNG: a 6-byte header and one 16-byte directory entry, then the image
const small = fs.readFileSync(path.join(outDir, 'favicon-32.png'));
const header = Buffer.alloc(22);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(1, 4); // one image
header.writeUInt8(32, 6); // width
header.writeUInt8(32, 7); // height
header.writeUInt16LE(1, 10); // colour planes
header.writeUInt16LE(32, 12); // bits per pixel
header.writeUInt32LE(small.length, 14);
header.writeUInt32LE(header.length, 18); // where the image starts
fs.writeFileSync(path.join(outDir, 'favicon.ico'), Buffer.concat([header, small]));
console.log('favicon.ico 32x32');

const mcpIcon = await sharp(Buffer.from(rounded), { density: 384 }).resize(64, 64).png({ compressionLevel: 9 }).toBuffer();
fs.writeFileSync(
  path.join(root, 'packages/core/worker/src/mcp/icon.ts'),
  `// Written by scripts/icons.ts. Inline, so an assistant needs no second request (64 px PNG).\nexport const MCP_ICON = 'data:image/png;base64,${mcpIcon.toString('base64')}';\n`,
);
console.log('mcp/icon.ts 64x64');
