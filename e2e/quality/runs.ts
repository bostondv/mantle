/**
 * Runs the quality suite N times (default 3) and writes one merged table with medians and ranges, so a flaky metric shows.
 *   npm run quality:runs -- [label] [runs]         e.g. npm run quality:runs -- baseline 3
 * Every run starts from a reset DB and a fresh production build (the Playwright webServer); QUALITY_REUSE=1 reuses a running server instead.
 * Budget misses do not fail the runs here (QUALITY_ENFORCE=0): the table is the output. Use `npm run quality` to gate.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { corePath, ROOT } from '../../scripts/lib/layout.ts';
import { writeMarkdown, type ResultsDoc } from './report.ts';

const label = process.argv[2] ?? 'baseline';
const runs = Number(process.argv[3] ?? 3);
const date = new Date().toISOString().slice(0, 10);
const dir = path.join(ROOT, 'docs/quality/results');
const docs: ResultsDoc[] = [];

for (let i = 1; i <= runs; i++) {
  const prefix = path.join(dir, `${date}-${label}-r${i}`);
  console.log(`\n=== quality run ${i}/${runs} ===`);
  const r = spawnSync('npx', ['playwright', 'test', '--config', corePath('e2e/quality/playwright.config.ts')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, QUALITY_ENFORCE: '0', QUALITY_LABEL: `${label}-r${i}`, QUALITY_OUT: prefix },
  });
  if (r.error) throw r.error;
  docs.push(JSON.parse(fs.readFileSync(`${prefix}.json`, 'utf8')) as ResultsDoc);
}

const out = path.join(dir, `${date}-${label}.md`);
fs.writeFileSync(out, writeMarkdown(docs.map((d) => ({ ...d, label: d.label })) as ResultsDoc[]));
console.log(`\nmerged: ${path.relative(ROOT, out)}`);
