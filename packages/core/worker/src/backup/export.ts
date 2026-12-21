import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';

/** Tables the backup leaves out: SQLite and Cloudflare internals. */
const INTERNAL = /^(sqlite_|_cf_|_fd_|d1_)/;

/**
 * Sign-in state never leaves the database: live sessions, pairing codes, recovery links and rate-limit counters.
 * login_codes and mail_outbox are the retired email sign-in; dropped by migration 0001, listed in case a copy remains.
 */
const AUTH = new Set(['sessions', 'pairings', 'signin_links', 'auth_counters', 'login_codes', 'mail_outbox']);

export interface DatabaseExport {
  exported_at: string;
  tables: Record<string, Record<string, unknown>[]>;
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Every user table in the database, from sqlite_master. */
export async function tableNames(db: Db): Promise<string[]> {
  const rows = (await db.all(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)) as { name: string }[];
  return rows.map((r) => r.name).filter((n) => !INTERNAL.test(n) && !AUTH.has(n));
}

/** `{exported_at, tables: {name: rows}}`: SELECT * from each table. `now` is epoch ms. */
export async function exportDatabase(db: Db, now: number): Promise<DatabaseExport> {
  const tables: DatabaseExport['tables'] = {};
  for (const name of await tableNames(db)) {
    tables[name] = (await db.all(sql.raw(`SELECT * FROM ${quoteIdent(name)}`))) as Record<string, unknown>[];
  }
  return { exported_at: new Date(now).toISOString(), tables };
}

/** gzip with the platform's CompressionStream. */
export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  // write and read at the same time: a large write waits for the reader to drain it
  const writing = writer.write(bytes).then(() => writer.close());
  const [out] = await Promise.all([new Response(cs.readable).arrayBuffer(), writing]);
  return new Uint8Array(out);
}
