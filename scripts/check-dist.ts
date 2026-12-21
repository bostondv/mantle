/**
 * Fails when the build leaks something private. Run after `npm run build` (npm run check:dist).
 *   - the entry's dist (apps/cloud/dist; apps/self/dist for the self-hosted entry), everything: the SESSION_KEY value from .dev.vars, PEM private keys, and the emails of the
 *     household.json on this machine (the household lives in D1 now, so the build holds no household at all; this
 *     catches a file that was bundled by mistake. Skipped when there is no household.json).
 *   - <dist>/client (the public assets): secret names (GOOGLE_CLIENT_SECRET, ...).
 *     The Worker bundle (dist/mantle) may name the secrets, but it never holds a secret value.
 *   - packages/core/web/src and packages/ui/src: no dangerouslySetInnerHTML (lint bans it too; this is the belt to that brace).
 *   - <dist>/client CSS: no #rrggbbaa / #rgba colours. The wall frame's WebView rejects them, so a translucent
 *     colour or shadow silently disappears there (vite.config.ts makes Lightning CSS write rgba()).
 */
import fs from 'node:fs';
import path from 'node:path';
import { CORE, layout, ROOT } from './lib/layout.ts';

// .dev.vars, household.json and the dist are the repo root's; the packages scanned for banned JSX are the core's
const root = ROOT;
const dist = path.join(layout.entryDir, 'dist');
const client = path.join(dist, 'client');
const SECRET_NAMES = ['GOOGLE_CLIENT_SECRET', 'ANTHROPIC_API_KEY'];
const PEM = '-----BEGIN';
const BANNED_JSX = 'dangerouslySetInnerHTML';

/** The local household import source, if this machine has one (gitignored). */
const householdFile = path.join(root, 'household.json');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** The value of KEY in a dotenv-style file, or undefined. */
function envValue(file: string, key: string): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[1] === key) return m[2]!.replace(/^(['"])(.*)\1$/, '$2');
  }
  return undefined;
}

function main(): number {
  if (!fs.existsSync(dist)) {
    console.error(`check:dist: ${path.relative(root, dist)} is missing. Run npm run ${layout.script('build')} first.`);
    return 1;
  }
  const members: { email?: string }[] = fs.existsSync(householdFile) ? (JSON.parse(fs.readFileSync(householdFile, 'utf8')).members ?? []) : [];
  const emails = members.map((m) => m.email).filter((e): e is string => !!e);
  if (!fs.existsSync(householdFile)) console.log('check:dist: no household.json here, so member emails are not checked');
  const sessionKey = envValue(path.join(root, '.dev.vars'), 'SESSION_KEY');
  if (!sessionKey) console.warn('check:dist: no SESSION_KEY in .dev.vars, so the session key value is not checked');

  const everywhere: [string, string][] = [];
  if (sessionKey) everywhere.push(['SESSION_KEY value', sessionKey]);
  everywhere.push(['PEM private key', PEM], ...emails.map((e): [string, string] => ['household member email', e]));
  const publicOnly: [string, string][] = SECRET_NAMES.map((n): [string, string] => [`secret name ${n}`, n]);

  const problems: string[] = [];
  for (const file of walk(dist)) {
    const bytes = fs.readFileSync(file);
    const rel = path.relative(root, file);
    const rules = file.startsWith(`${client}${path.sep}`) ? [...everywhere, ...publicOnly] : everywhere;
    for (const [what, needle] of rules) {
      if (needle && bytes.includes(Buffer.from(needle, 'utf8'))) problems.push(`${rel}: contains ${what}`);
    }
  }

  for (const file of walk(client).filter((f) => f.endsWith('.css'))) {
    const hex = fs.readFileSync(file, 'utf8').match(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{4})(?![0-9a-zA-Z_-])/g);
    if (hex) problems.push(`${path.relative(root, file)}: hex colours with alpha (${[...new Set(hex)].slice(0, 3).join(', ')}), which the frame drops`);
  }

  for (const dir of ['packages/core/web/src', 'packages/ui/src']) {
    for (const file of walk(path.join(CORE, dir)).filter((f) => /\.tsx?$/.test(f))) {
      if (fs.readFileSync(file, 'utf8').includes(BANNED_JSX)) problems.push(`${path.relative(CORE, file)}: uses ${BANNED_JSX}`);
    }
  }

  if (problems.length) {
    console.error(`check:dist failed (${problems.length}):`);
    for (const p of problems) console.error(`  ${p}`);
    return 1;
  }
  console.log(`check:dist ok: ${walk(dist).length} files in ${path.relative(root, dist)} checked`);
  return 0;
}

process.exitCode = main();
