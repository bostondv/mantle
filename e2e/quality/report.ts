import type { Row } from './fixtures.ts';

export interface ResultsDoc {
  date: string;
  label: string;
  status: string;
  target: string;
  rows: Row[];
  tests: Array<{ title: string; project: string; status: string; error?: string; retriedAfter?: string }>;
}

const PROFILES = ['phone', 'phone-throttled', 'frame'] as const;
const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};
const fmt = (v: number | string | boolean) => (typeof v === 'number' ? (Math.abs(v) >= 100 ? String(Math.round(v)) : String(Math.round(v * 1000) / 1000)) : String(v));

/**
 * Markdown for one or several runs of the same suite. With several docs the number shown per cell is the median and the
 * spread (min-max) is added, so a flaky metric is visible at a glance. A cell is marked with ✗ when the median is over budget.
 */
export function writeMarkdown(docs: ResultsDoc[]): string {
  const head = docs[0]!;
  const out: string[] = [];
  out.push(`# Quality results ${head.date} (${docs.map((d) => d.label).join(', ')})`);
  out.push('');
  out.push(`Target: \`${head.target}\` build. Runs: ${docs.length}${docs.length > 1 ? ' (cells show the median; the range is in brackets when it differs)' : ''}. ✗ = over budget; "info" rows have no budget.`);
  out.push('');

  // group rows by journey/step/metric
  type Key = string;
  const groups = new Map<Key, { journey: string; step: string; metric: string; unit: string; budget?: number | string; op?: string; hard: boolean; cells: Map<string, Array<Row>> }>();
  for (const d of docs)
    for (const r of d.rows) {
      const k = `${r.journey}\u0000${r.step}\u0000${r.metric}`;
      let g = groups.get(k);
      if (!g) groups.set(k, (g = { journey: r.journey, step: r.step, metric: r.metric, unit: r.unit, budget: r.budget, op: r.op, hard: r.hard, cells: new Map() }));
      const list = g.cells.get(r.profile) ?? [];
      list.push(r);
      g.cells.set(r.profile, list);
    }

  const journeys = [...new Set([...groups.values()].map((g) => g.journey))];
  for (const j of journeys) {
    out.push(`## ${j}`);
    out.push('');
    out.push('| Step | Metric | Budget | phone (WebKit) | phone-throttled (Chromium 4x) | frame (Chromium 1280x800, 4x) |');
    out.push('|---|---|---|---|---|---|');
    for (const g of groups.values()) {
      if (g.journey !== j) continue;
      const budget = g.budget == null ? 'info' : `${g.op ?? '<='} ${g.budget}${g.unit}`;
      const cells = PROFILES.map((p) => {
        const rs = g.cells.get(p);
        if (!rs) return '';
        const nums = rs.map((r) => r.value).filter((v): v is number => typeof v === 'number');
        if (nums.length === rs.length) {
          const m = median(nums);
          const lo = Math.min(...nums);
          const hi = Math.max(...nums);
          const bad = g.hard && g.budget != null && !(g.op === '>=' ? m >= (g.budget as number) : m <= (g.budget as number));
          return `${bad ? '✗ ' : ''}${fmt(m)}${g.unit}${lo !== hi ? ` [${fmt(lo)}-${fmt(hi)}]` : ''}`;
        }
        const vals = [...new Set(rs.map((r) => fmt(r.value)))];
        const bad = g.hard && rs.some((r) => !r.pass);
        return `${bad ? '✗ ' : ''}${vals.join(' / ')}`;
      });
      const note = [...g.cells.values()].flat().find((r) => r.note)?.note;
      out.push(`| ${g.step} | ${g.metric}${note ? ` <sub>${note.replace(/\|/g, '/')}</sub>` : ''} | ${budget} | ${cells.join(' | ')} |`);
    }
    out.push('');
  }

  const retried = docs.flatMap((d) => d.tests.filter((t) => t.retriedAfter && t.status === 'passed'));
  if (retried.length) {
    out.push('## Passed only on retry (first attempt missed a budget)');
    out.push('');
    for (const t of retried) out.push(`- **${t.project}** ${t.title}: ${(t.retriedAfter ?? '').split('\n')[0]}`);
    out.push('');
  }
  const failed = docs.flatMap((d) => d.tests.filter((t) => t.status !== 'passed'));
  if (failed.length) {
    out.push('## Tests that failed or crashed');
    out.push('');
    for (const t of failed) out.push(`- **${t.project}** ${t.title}: ${t.status}${t.error ? `\n\n  \`\`\`\n${t.error.replace(/^/gm, '  ')}\n  \`\`\`` : ''}`);
    out.push('');
  }
  return out.join('\n');
}
