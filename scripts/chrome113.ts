/**
 * Chrome 113.0.5672.63 (Chrome for Testing, the first CfT build) is the wall frame's WebView engine (Android WebView 113).
 * The tablet and frame-size Playwright projects launch it instead of Playwright's bundled (much newer) Chromium, so
 * Chrome-113-only breakage shows in e2e/quality rather than on the device.
 *
 * - `import { chrome113 } from '../scripts/chrome113.ts'` gives `{ path, version }` synchronously for the Playwright configs
 *   (`path` is null when the binary is not downloaded yet).
 * - `npm run chrome113` (also run before `e2e` and `quality`) downloads it once into node_modules/.cache/chrome-113 and exits 0
 *   when offline with a loud notice; with CHROME113=required (set by `verify`) a missing binary is a failure.
 * Download: plain fetch of the CfT zip, extracted with the system `unzip` (@puppeteer/browsers drops files from this archive).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './lib/layout.ts';

export const CHROME_VERSION = '113.0.5672.63';
const cacheDir = path.join(ROOT, 'node_modules/.cache/chrome-113');

function target(): { platform: string; bin: string } | null {
  const { platform, arch } = process;
  if (platform === 'darwin') {
    const p = arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
    return { platform: p, bin: `chrome-${p}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` };
  }
  if (platform === 'linux' && arch === 'x64') return { platform: 'linux64', bin: 'chrome-linux64/chrome' };
  return null; // CfT 113 has no other builds (no linux arm64, no windows here)
}

export function chrome113(): { path: string | null; version: string } {
  const t = target();
  const bin = t && path.join(cacheDir, CHROME_VERSION, t.bin);
  return { path: bin && fs.existsSync(bin) ? bin : null, version: CHROME_VERSION };
}

/**
 * Playwright launchOptions for the Chrome 113 projects ({} when the binary is missing). The blink-settings pin the touch screen's
 * media features (pointer: coarse, hover: none) before the first script runs, like the frame's WebView: in 113, touch emulation
 * lands after the document starts, so code reading matchMedia at boot (useCoarsePointer) saw a mouse.
 */
export function chrome113Launch(): { launchOptions?: { executablePath: string; args: string[] } } {
  const { path: executablePath } = chrome113();
  return executablePath
    ? { launchOptions: { executablePath, args: ['--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1'] } }
    : {};
}

async function ensure(): Promise<void> {
  const required = process.env.CHROME113 === 'required';
  const fail = (msg: string) => {
    console.error(`\nchrome113: ${msg}`);
    if (required) process.exit(1);
    console.error('chrome113: the Chrome 113 projects fall back to Playwright\'s bundled Chromium for this run (NOT the frame\'s engine). Set CHROME113=required to make this an error.\n');
    process.exit(0);
  };
  const t = target();
  if (!t) return fail(`no Chrome for Testing ${CHROME_VERSION} build for ${process.platform}/${process.arch}.`);
  if (chrome113().path) return;
  const url = `https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/${t.platform}/chrome-${t.platform}.zip`;
  console.log(`chrome113: downloading Chrome ${CHROME_VERSION} (${t.platform}, ~100 MB, once) from ${url}`);
  const dest = path.join(cacheDir, CHROME_VERSION);
  const zip = path.join(cacheDir, `${CHROME_VERSION}-${t.platform}.zip`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  } catch (e) {
    return fail(`could not download Chrome ${CHROME_VERSION} (${(e as Error).message}); offline? Run \`npm run chrome113\` when online.`);
  }
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const r = spawnSync('unzip', ['-q', zip, '-d', dest], { stdio: 'inherit' });
  fs.rmSync(zip, { force: true });
  if (r.status !== 0) {
    fs.rmSync(dest, { recursive: true, force: true });
    return fail('could not extract the download (is `unzip` installed?).');
  }
  const v = spawnSync(chrome113().path ?? '', ['--version'], { encoding: 'utf8' });
  if (v.status !== 0) return fail(`the downloaded Chrome does not start${process.platform === 'linux' ? ' (missing system libraries? try `npx playwright install-deps chromium`)' : ''}.`);
  console.log(`chrome113: ready, ${v.stdout.trim()}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await ensure();
