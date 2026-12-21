import fs from 'node:fs';
import path from 'node:path';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { ROOT } from '../../scripts/lib/layout.ts';
import type { Row } from './fixtures.ts';
import { writeMarkdown, type ResultsDoc as Doc } from './report.ts';

/**
 * Collects every test's `quality-rows` attachment into docs/quality/results/<date>-<label>.json and renders the markdown
 * table next to it. QUALITY_LABEL names the run (default "run"); QUALITY_OUT overrides the output prefix.
 * Failed tests are recorded too (a test that crashed before measuring shows as a `test failed` row).
 */
export default class QualityReporter implements Reporter {
  // One entry per test: a retry replaces the earlier attempt's rows, so a metric is never counted twice.
  private byTest = new Map<string, { rows: Row[]; details: unknown[]; entry: Doc['tests'][number] }>();

  onTestEnd(test: TestCase, result: TestResult) {
    const project = test.parent.project()?.name ?? '?';
    const rows: Row[] = [];
    const details: unknown[] = [];
    for (const a of result.attachments) {
      if (!a.body || (a.name !== 'quality-rows' && a.name !== 'quality-detail')) continue;
      try {
        const data = JSON.parse(a.body.toString()) as unknown[];
        if (a.name === 'quality-rows') rows.push(...(data as Row[]));
        else details.push({ test: test.title, project, data });
      } catch {
        /* ignore a corrupt attachment */
      }
    }
    const error = result.status === 'passed' ? undefined : result.errors.map((e) => (e.message ?? '').split('\n').slice(0, 6).join('\n')).join('\n---\n');
    const prev = this.byTest.get(test.id);
    // the first failed attempt's error is kept so a pass-on-retry is visible in the results, never silent
    const retriedAfter = prev ? (prev.entry.retriedAfter ?? prev.entry.error) : undefined;
    this.byTest.set(test.id, { rows, details, entry: { title: test.title, project, status: result.status, error, ...(retriedAfter ? { retriedAfter } : {}) } });
  }

  onEnd(result: FullResult) {
    const date = new Date().toISOString().slice(0, 10);
    const label = process.env.QUALITY_LABEL ?? 'run';
    const prefix = process.env.QUALITY_OUT ?? path.join(ROOT, 'docs/quality/results', `${date}-${label}`);
    fs.mkdirSync(path.dirname(prefix), { recursive: true });
    const all = [...this.byTest.values()];
    const rows = all.flatMap((t) => t.rows);
    const details = all.flatMap((t) => t.details);
    const tests = all.map((t) => t.entry);
    const doc: Doc = { date, label, status: result.status, target: process.env.QUALITY_TARGET ?? 'preview', rows, tests };
    fs.writeFileSync(`${prefix}.json`, JSON.stringify(doc, null, 1));
    fs.writeFileSync(`${prefix}.md`, writeMarkdown([doc]));
    if (details.length) fs.writeFileSync(`${prefix}.details.json`, JSON.stringify(details, null, 1));
    const retried = tests.filter((t) => t.retriedAfter);
    console.log(`\nquality results: ${path.relative(ROOT, prefix)}.{json,md}  (${rows.length} measurements, ${rows.filter((r) => r.hard && !r.pass).length} over budget)`);
    if (retried.length) {
      console.log(`\nPassed only on retry (${retried.filter((t) => t.status === 'passed').length}) or failed both attempts (${retried.filter((t) => t.status !== 'passed').length}); the first attempt's miss:`);
      for (const t of retried) console.log(`  [${t.project}] ${t.title}: ${t.status}\n    ${(t.retriedAfter ?? '').split('\n').slice(0, 3).join('\n    ')}`);
    }
  }
}
