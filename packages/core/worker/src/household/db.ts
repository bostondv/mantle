import { drizzle, type DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import type { Db } from '../db/index.ts';
import * as schema from '../db/schema.ts';

/** The synchronous drizzle database over the object's SQLite: for writes that must sit in one transactionSync. */
export type SyncDb = DrizzleSqliteDODatabase<typeof schema>;

export function openSyncDb(storage: DurableObjectStorage): SyncDb {
  return drizzle(storage, { schema });
}

/**
 * The household's database as the route code sees it (Db). D1 has an atomic db.batch and durable-sqlite does not, so the
 * batch shim runs the statements in one synchronous transaction; a throw inside rolls every one back. Callers never read
 * batch results, so the shim returns one entry per statement.
 * Typed as Db by one cast: the builders run synchronously here, and awaiting them gives the same values the route code reads.
 */
export function openDb(storage: DurableObjectStorage): Db {
  const sync = openSyncDb(storage);
  Object.assign(sync, {
    batch: async (stmts: { run(): unknown }[]) => storage.transactionSync(() => stmts.map((s) => s.run())),
  });
  return sync as unknown as Db;
}
