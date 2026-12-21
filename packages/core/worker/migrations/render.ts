// Pure: turns drizzle's migration files into the bundled list (migrations/index.ts). No I/O, so the generator
// (scripts/gen-migrations.ts) and the test that fails on a stale index share one renderer.

export interface MigrationFile {
  /** The drizzle tag, e.g. 0017_pantry_defaults (the file is <tag>.sql). */
  tag: string;
  sql: string;
}

export const BREAKPOINT = '--> statement-breakpoint';

/** One statement per entry, in order: drizzle separates statements with the breakpoint comment. */
export function splitStatements(sql: string): string[] {
  return sql
    .split(BREAKPOINT)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The whole generated module, from the files in journal order. */
export function renderMigrationsIndex(files: readonly MigrationFile[]): string {
  const entries = files.map((f) => {
    const statements = splitStatements(f.sql).map((s) => `      ${JSON.stringify(s)},`);
    return ['  {', `    name: ${JSON.stringify(f.tag)},`, '    statements: [', ...statements, '    ],', '  },'].join('\n');
  });
  return [
    '// GENERATED from migrations/*.sql by scripts/gen-migrations.ts (npm run db:generate -w @fd/worker). Do not edit by hand.',
    '// Migrations are append-only: a schema change is a new drizzle migration, never an edit to one that has run.',
    'export interface Migration {',
    '  readonly name: string;',
    '  readonly statements: readonly string[];',
    '}',
    '',
    'export const MIGRATIONS: readonly Migration[] = [',
    ...entries,
    '];',
    '',
  ].join('\n');
}
