/**
 * Keeps personal data out of the repo. Scans every tracked file (git ls-files) and fails on:
 *   email-domain   a mailbox whose domain is not fictional: example.com, example.org, example.net, *.test, and Google
 *                  group calendar IDs (<id>@group.calendar.google.com are calendar identifiers, not mailboxes). The userinfo
 *                  of a URL (https://user:password@host) is not a mailbox.
 *   personal-path  /Users/, and ~/Plans. ALLOW names the exact
 *                  tokens a file may keep; nothing else is exempt. The owner's handle and domains go in PII_TERMS or .pii.local.
 *   personal-term  the real family names and the old home coordinates. They are never committed: they come from PII_TERMS
 *                  (comma-separated) or the gitignored .pii.local (one per line; # starts a comment). Terms match
 *                  case-insensitively on word boundaries. A term followed by a generic CSS family (", serif") is a font
 *                  fallback and passes. With neither source the check is skipped, and it says so.
 *   image          a binary image over 100 KB outside IMAGE_FOLDERS.
 * A finding prints file:line and the rule. A personal term is never printed.
 *
 *   npm run check:pii                                     the unit tests, then the scan (the pre-push hook and verify run it)
 *   PII_TERMS="First,Second,43.6532" npm run check:pii    terms for one run, nothing written
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './lib/layout.ts';

export { ROOT };

export type Rule = 'email-domain' | 'personal-path' | 'personal-term' | 'image';

export interface Entry {
  /** Repo-relative path. */
  file: string;
  bytes: Uint8Array;
}

export interface Finding {
  file: string;
  /** 1-based. Absent for a binary file. */
  line?: number;
  rule: Rule;
  /** What matched. A personal term is never echoed. */
  detail: string;
}

export interface Allow {
  file: string;
  /** Lower-case tokens the file may contain. */
  tokens: string[];
}

export interface Options {
  /** Personal terms (the real names and coordinates) from PII_TERMS and .pii.local. */
  terms: string[];
  allow?: Allow[];
}

/** Files that may keep a personal token, and only that token. Empty in the public repo. A new entry needs a reason. */
/** Extra entries a host repo that carries this one keeps in <root>/.pii-allow.json, as [{ "file": "...", "tokens": ["..."] }]. */
function hostAllow(root: string = ROOT): Allow[] {
  const file = path.join(root, '.pii-allow.json');
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Allow[]) : [];
}

const ALLOW: Allow[] = hostAllow();

/** The checker and its test name the patterns themselves, so they are not scanned. */
const SELF = new Set(['scripts/check-pii.ts', 'scripts/check-pii.test.ts']);

/** Domains that are never a family's mailbox: the documentation domains, Google group calendar IDs and the product's own addresses (its sender and support@). */
const FICTIONAL_DOMAINS = ['example.com', 'example.org', 'example.net', 'group.calendar.google.com', 'send.getmantle.fyi', 'getmantle.fyi'];
const FICTIONAL_TLDS = ['test'];

/** Fixtures (generated, text-free), design renders and app or PWA icons. A big image anywhere else fails. */
const IMAGE_FOLDERS = ['design/', 'fixtures/', 'apps/frame/res/', 'packages/core/web/public/'];
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|heic|heif|bmp|tiff?)$/i;
const IMAGE_MAX_BYTES = 100 * 1024;

const EMAIL = /([A-Za-z0-9._%+-]+)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9-])/g;
/** The text before an address that makes it URL userinfo (scheme://user:password@host). */
const URL_USERINFO = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@]*:?$/;
/** The macOS home directory is case-sensitive: /users/ is a Google API path segment (users/@me). */
const HOME_DIR = /\/Users\//g;
const PERSONAL_PATH = /~\/Plans/gi;
/** A term followed by a generic CSS family is a font fallback, not a name. */
const FONT_FALLBACK = /^['"]?\s*,\s*(?:serif|sans-serif|monospace|system-ui)\b/i;

function fictionalDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  const tld = d.slice(d.lastIndexOf('.') + 1);
  return FICTIONAL_TLDS.includes(tld) || FICTIONAL_DOMAINS.some((f) => d === f || d.endsWith(`.${f}`));
}

function termPattern(term: string): RegExp {
  // a word boundary is any character that is not a letter or digit, so a term does not match inside a longer word
  return new RegExp(`(?<![A-Za-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi');
}

function scanText(file: string, text: string, terms: RegExp[], tokens: string[]): Finding[] {
  const findings: Finding[] = [];
  for (const [i, content] of text.split('\n').entries()) {
    const line = i + 1;
    for (const m of content.matchAll(EMAIL)) {
      if (URL_USERINFO.test(content.slice(0, m.index))) continue;
      if (!fictionalDomain(m[2])) findings.push({ file, line, rule: 'email-domain', detail: m[0] });
    }
    for (const m of content.matchAll(HOME_DIR)) {
      if (!tokens.includes(m[0].toLowerCase())) findings.push({ file, line, rule: 'personal-path', detail: m[0] });
    }
    for (const m of content.matchAll(PERSONAL_PATH)) {
      if (!tokens.includes(m[0].toLowerCase())) findings.push({ file, line, rule: 'personal-path', detail: m[0] });
    }
    for (const re of terms) {
      for (const m of content.matchAll(re)) {
        if (!FONT_FALLBACK.test(content.slice(m.index + m[0].length))) {
          findings.push({ file, line, rule: 'personal-term', detail: 'a term from PII_TERMS or .pii.local' });
        }
      }
    }
  }
  return findings;
}

/** The findings for the given files. Pure: reading the repo is the caller's job. */
export function scanEntries(entries: Entry[], options: Options): Finding[] {
  const terms = options.terms.map(termPattern);
  const allow = options.allow ?? ALLOW;
  const findings: Finding[] = [];
  for (const { file, bytes } of entries) {
    if (SELF.has(file)) continue;
    if (IMAGE.test(file) && bytes.length > IMAGE_MAX_BYTES && !IMAGE_FOLDERS.some((f) => file.startsWith(f))) {
      findings.push({ file, rule: 'image', detail: `${Math.round(bytes.length / 1024)} KB, outside ${IMAGE_FOLDERS.join(' ')}` });
    }
    if (bytes.subarray(0, 8000).includes(0)) continue; // binary: the text rules do not apply
    const tokens = allow.filter((a) => a.file === file).flatMap((a) => a.tokens);
    const fileTerms = terms;
    findings.push(...scanText(file, new TextDecoder().decode(bytes), fileTerms, tokens));
  }
  return findings;
}

/** Every tracked file as it is in the working tree. A symlink is scanned by its target, which is what git stores. */
export function trackedEntries(root: string = ROOT): Entry[] {
  const entries: Entry[] = [];
  for (const file of execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0')) {
    if (!file) continue;
    const abs = path.join(root, file);
    try {
      const stat = fs.lstatSync(abs);
      if (stat.isSymbolicLink()) entries.push({ file, bytes: Buffer.from(fs.readlinkSync(abs)) });
      else if (stat.isFile()) entries.push({ file, bytes: fs.readFileSync(abs) });
    } catch (err) {
      // deleted in the working tree and not staged yet; any other read error must fail the check
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  return entries;
}

/** Personal terms from PII_TERMS (comma-separated) and the text of .pii.local (one per line; # starts a comment). */
export function parseTerms(envValue: string | undefined, localText: string): string[] {
  return [...(envValue ?? '').split(','), ...localText.split('\n')]
    .map((t) => t.trim())
    .filter((t) => t !== '' && !t.startsWith('#'));
}

function main(): void {
  const localFile = path.join(ROOT, '.pii.local');
  const terms = parseTerms(process.env.PII_TERMS, fs.existsSync(localFile) ? fs.readFileSync(localFile, 'utf8') : '');
  if (terms.length === 0) {
    console.log('check:pii: no PII_TERMS and no .pii.local, so the name and coordinate checks were skipped.');
  }
  const entries = trackedEntries();
  const findings = scanEntries(entries, { terms });
  for (const f of findings) console.error(`${f.file}${f.line === undefined ? '' : `:${f.line}`}  ${f.rule}  ${f.detail}`);
  if (findings.length > 0) {
    console.error(`check:pii: ${findings.length} finding(s). Remove the data, or add the token to ALLOW in scripts/check-pii.ts with a reason.`);
    process.exit(1);
  }
  console.log(`check:pii: ${entries.length} tracked files clean.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
