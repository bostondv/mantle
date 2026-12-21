/**
 * A D1Database-compatible view of one household's SQLite: the harness's `env.DB`. Test files keep their raw SQL and their
 * `drizzle-orm/d1` calls; the statements run inside the household object, on the storage the app reads, so a test sees
 * what a request sees. Each call is one runInDurableObject, and a batch is one transaction (all or nothing), as in D1.
 */
import { runInDurableObject } from 'cloudflare:test';

type Row = Record<string, unknown>;
interface Outcome {
  rows: Row[];
  meta: { changes: number; last_row_id: number; rows_read: number; rows_written: number; duration: number; served_by: string };
}

const WRITE = /^\s*(insert|update|delete|replace)\b/i;

/** Runs one statement on the storage; the changes count comes from the statement that just ran (writes only). */
function execute(storage: DurableObjectStorage, sql: string, params: unknown[]): Outcome {
  const cursor = storage.sql.exec(sql, ...params);
  const rows = cursor.toArray() as Row[];
  const write = WRITE.test(sql);
  const last = write ? storage.sql.exec<{ c: number; id: number }>('SELECT changes() AS c, last_insert_rowid() AS id').one() : null;
  const written = last?.c ?? 0;
  return {
    rows,
    meta: {
      changes: written,
      last_row_id: last?.id ?? 0,
      rows_read: cursor.rowsRead,
      rows_written: cursor.rowsWritten,
      duration: 0,
      served_by: 'household-object',
    },
  };
}

const result = (o: Outcome) => ({ success: true, results: o.rows, meta: o.meta });

class Statement {
  constructor(
    private readonly stub: DurableObjectStub,
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): Statement {
    return new Statement(this.stub, this.sql, values);
  }

  async run() {
    return result(await runInDurableObject(this.stub, (_, state) => execute(state.storage, this.sql, this.params)));
  }

  async all() {
    return result(await runInDurableObject(this.stub, (_, state) => execute(state.storage, this.sql, this.params)));
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const { results } = await this.all();
    const row = results[0] as Row | undefined;
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const rows = await runInDurableObject(this.stub, (_, state) => {
      const cursor = state.storage.sql.exec(this.sql, ...this.params);
      const names = cursor.columnNames;
      const values = Array.from(cursor.raw()) as unknown[][];
      return options?.columnNames ? [names, ...values] : values;
    });
    return rows as T[];
  }
}

/** The shim over one household object: `prepare`, `batch`, `exec`. */
export function d1Shim(stub: DurableObjectStub): D1Database {
  const db = {
    prepare: (sql: string) => new Statement(stub, sql),
    batch: (statements: Statement[]) =>
      runInDurableObject(stub, (_, state) =>
        state.storage.transactionSync(() => statements.map((s) => result(execute(state.storage, s.sql, s.params)))),
      ),
    exec: async (sql: string) => {
      const statements = sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);
      await runInDurableObject(stub, (_, state) => {
        for (const s of statements) state.storage.sql.exec(s);
      });
      return { count: statements.length, duration: 0 };
    },
  };
  return db as unknown as D1Database;
}
