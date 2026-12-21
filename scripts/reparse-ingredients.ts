/**
 * Re-parses every stored ingredient from its `raw` line with the current parser, and would print what changes.
 *
 * Not runnable. Ingredients now live in each household's Durable Object, not in D1, and no `DB` binding exists, so the
 * `wrangler d1 execute DB` path this script used no longer reaches them. The CLI refuses and reads and writes nothing.
 * A port needs a decision first: a local route to read and update the object for dev, and an object job for production.
 * diffRows and updateSql are the pure part that port would reuse. The header rules below still hold for it:
 * only qty, unit, item and note are rewritten; `raw`, `grp` and the position are left alone; rows whose parse is
 * unchanged are not touched. Review a dry-run diff first: an item edited by hand whose raw line still parses to the
 * old value would be overwritten.
 */
import { pathToFileURL } from 'node:url';
import { parseIngredient } from '../packages/core/worker/src/meals/ingredient.ts';

export interface StoredIngredient {
  id: number;
  recipe_id: string;
  raw: string;
  qty: number | null;
  unit: string | null;
  item: string | null;
  note: string | null;
}

export interface Change {
  id: number;
  recipe_id: string;
  raw: string;
  next: Pick<StoredIngredient, 'qty' | 'unit' | 'item' | 'note'>;
  fields: string[];
}

const REFUSED =
  "reparse-ingredients: ingredients now live in each household's Durable Object, not in D1, so this script cannot reach them. " +
  'Nothing was read or written. Porting it needs a decision (a local route plus an object job).';

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('usage: npm run reparse-ingredients -- [--apply] [--remote]');
  process.exit(1);
}

export function parseArgs(argv: string[]): { apply: boolean; remote: boolean } {
  for (const a of argv) if (a !== '--apply' && a !== '--remote') usage(`unknown option ${a}`);
  return { apply: argv.includes('--apply'), remote: argv.includes('--remote') };
}

const sameNum = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-9);
const same = (a: string | null, b: string | null) => (a ?? null) === (b ?? null);

/** Re-parses each stored row; returns only the rows whose qty, unit, item or note would change. */
export function diffRows(rows: StoredIngredient[]): { scanned: number; changes: Change[] } {
  const changes: Change[] = [];
  for (const row of rows) {
    const p = parseIngredient(row.raw);
    // a heading line never becomes an ingredient, so there is nothing to compare against
    if (p.heading !== undefined) continue;
    const next = { qty: p.qty, unit: p.unit, item: p.item, note: p.note };
    const fields: string[] = [];
    if (!sameNum(row.qty, next.qty)) fields.push('qty');
    if (!same(row.unit, next.unit)) fields.push('unit');
    if (!same(row.item, next.item)) fields.push('item');
    if (!same(row.note, next.note)) fields.push('note');
    if (fields.length) changes.push({ id: row.id, recipe_id: row.recipe_id, raw: row.raw, next, fields });
  }
  return { scanned: rows.length, changes };
}

export function updateSql(changes: Change[]): string[] {
  return changes.map((c) => {
    const set = c.fields.map((f) => {
      const v = c.next[f as keyof typeof c.next];
      return `${f} = ${v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`}`;
    });
    return `UPDATE ingredients SET ${set.join(', ')} WHERE id = ${c.id};`;
  });
}

function main(): void {
  parseArgs(process.argv.slice(2));
  console.error(REFUSED);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
