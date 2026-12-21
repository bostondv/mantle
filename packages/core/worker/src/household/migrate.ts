// Applies the household's migrations to its SQLite, in order, one transaction each. The runtime's own tables come first.
// A migration is recorded in _fd_migrations inside its own transaction, so a failure leaves the schema as it was and the
// migration is tried again on the next start. The first failure stops the run: a later migration never applies first.

export interface Migration {
  readonly name: string;
  readonly statements: readonly string[];
}

/** Created before any migration: the applied list, the household's meta (id, created_at, last nightly) and the KV store. */
const RUNTIME_TABLES = [
  'CREATE TABLE IF NOT EXISTS _fd_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS _fd_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS _fd_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER)',
];

/** A migration that failed: names it (never the SQL's values), with the error's type. */
export class MigrationError extends Error {
  constructor(readonly migration: string, cause: unknown) {
    super(`migration ${migration} failed: ${cause instanceof Error ? cause.name : 'unknown'}`);
    this.name = 'MigrationError';
  }
}

/** Applies every migration not yet recorded. Returns the names applied by this call. Throws MigrationError on the first failure. */
export function migrate(storage: DurableObjectStorage, migrations: readonly Migration[], now = Date.now()): string[] {
  const sql = storage.sql;
  for (const statement of RUNTIME_TABLES) sql.exec(statement);
  const done = new Set(sql.exec<{ name: string }>('SELECT name FROM _fd_migrations').toArray().map((r) => r.name));
  const applied: string[] = [];
  for (const m of migrations) {
    if (done.has(m.name)) continue;
    try {
      storage.transactionSync(() => {
        for (const statement of m.statements) sql.exec(statement);
        sql.exec('INSERT INTO _fd_migrations (name, applied_at) VALUES (?, ?)', m.name, now);
      });
    } catch (err) {
      throw new MigrationError(m.name, err);
    }
    applied.push(m.name);
  }
  return applied;
}
