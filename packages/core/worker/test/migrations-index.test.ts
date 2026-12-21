/**
 * The bundled migration list (migrations/index.ts) is what the generator writes from drizzle's journal and SQL files. A stale
 * index would make the household Durable Object apply a different schema from the one drizzle generated.
 */
import { describe, expect, it } from 'vitest';
import journal from '../migrations/meta/_journal.json';
import { MIGRATIONS } from '../migrations/index.ts';
import { renderMigrationsIndex, splitStatements, type MigrationFile } from '../migrations/render.ts';

const committed = (import.meta.glob('../migrations/index.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)[
  '../migrations/index.ts'
];
const sqlFiles = import.meta.glob('../migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const entries = (journal as { entries: { tag: string }[] }).entries;

function sqlOf(tag: string): string {
  const sql = sqlFiles[`../migrations/${tag}.sql`];
  if (sql === undefined) throw new Error(`no SQL file for journal entry ${tag}`);
  return sql;
}

describe('the bundled migration list', () => {
  it('is exactly what the generator writes from the journal and SQL files', () => {
    expect(committed).toBeTruthy();
    const files: MigrationFile[] = entries.map((e) => ({ tag: e.tag, sql: sqlOf(e.tag) }));
    expect(committed).toBe(renderMigrationsIndex(files));
  });

  it('lists the journal in order, each with the statements of its SQL file', () => {
    expect(MIGRATIONS.map((m) => m.name)).toEqual(entries.map((e) => e.tag));
    for (const m of MIGRATIONS) expect(m.statements).toEqual(splitStatements(sqlOf(m.name)));
  });

  it('every SQL file is in the journal, so none is silently left out', () => {
    const tags = Object.keys(sqlFiles)
      .map((p) => p.slice('../migrations/'.length, -'.sql'.length))
      .sort();
    expect(tags).toEqual(entries.map((e) => e.tag).sort());
  });
});
