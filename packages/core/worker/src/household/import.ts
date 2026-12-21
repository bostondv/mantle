// The legacy import, on the household object's side. The operator's import (household/legacy.ts, routes/operator.ts) reads the
// single-family deployment's rows and sends them here in batches: the object writes them into its own tables and key-value
// store, and can recount the photo bytes once the objects are in. The table and column names are the object's own (a column it
// does not have is dropped and reported, a table it does not have is refused), so a caller cannot write anywhere else. Each call
// is one transaction. Rows are upserts (INSERT OR REPLACE), so a run that stopped part way can be run again; `clear` is the only
// thing that empties a table, and only the operator's replace asks for it.
import { z } from 'zod';
import { recountPhotoBytes } from '../entitlements/usage.ts';
import { openDb } from './db.ts';

/** A value a legacy row holds: SQLite's types. Booleans are stored as 0/1. */
export type ImportCell = string | number | boolean | null | ArrayBuffer;

/** One table's rows: `rows[i]` is aligned with `columns`. */
export interface ImportTable {
  name: string;
  columns: string[];
  rows: ImportCell[][];
}

/** A key-value entry for the object's store (`_fd_kv`): text, or bytes when the legacy value was not valid text. */
export interface ImportKv {
  key: string;
  value: string | ArrayBuffer;
  /** epoch ms, or null for no expiry */
  expires_at: number | null;
}

export type ImportTablesInput =
  | { op: 'inspect' }
  | { op: 'write'; clear?: boolean; tables?: ImportTable[]; kv?: ImportKv[]; photoBytes?: boolean };

export interface ImportTableResult {
  name: string;
  /** the columns written (the caller's columns this table has) */
  columns: string[];
  /** rows in the table after this call */
  count: number;
  /** rows this call wrote */
  inserted: number;
  /** the caller's columns this table does not have */
  dropped: string[];
}

export type ImportTablesResult = { ok: true; tables: ImportTableResult[]; kv: number; photoBytes: number | null } | { ok: false; message: string };

const MAX_ROWS = 2000;
const CELL = z.union([z.string(), z.number(), z.boolean(), z.null(), z.instanceof(ArrayBuffer)]);
const TABLE = z
  .object({
    name: z.string().min(1).max(80),
    columns: z.array(z.string().min(1).max(120)).min(1).max(300),
    rows: z.array(z.array(CELL)).max(MAX_ROWS),
  })
  .strict();
const KV = z.object({ key: z.string().min(1).max(512), value: z.union([z.string(), z.instanceof(ArrayBuffer)]), expires_at: z.number().nullable() }).strict();
const INPUT = z.discriminatedUnion('op', [
  z.object({ op: z.literal('inspect') }).strict(),
  z
    .object({
      op: z.literal('write'),
      clear: z.boolean().optional(),
      tables: z.array(TABLE).max(60).optional(),
      kv: z.array(KV).max(200).optional(),
      photoBytes: z.boolean().optional(),
    })
    .strict(),
]);

/** A SQL identifier, quoted. The names come from the object's own schema, checked before they reach a statement. */
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

const run = (storage: DurableObjectStorage, sql: string, ...bindings: (string | number | ArrayBuffer | null)[]) =>
  storage.sql.exec(sql, ...bindings).toArray();

/** The app's own tables: every table but the runtime's (`_fd_*`) and SQLite's. */
function appTables(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_fd_' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name")
    .toArray()
    .map((r) => r.name);
}

function columnsOf(storage: DurableObjectStorage, table: string): string[] {
  return storage.sql
    .exec<{ name: string }>(`PRAGMA table_info(${quote(table)})`)
    .toArray()
    .map((r) => r.name);
}

const countRows = (storage: DurableObjectStorage, table: string): number =>
  storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${quote(table)}`).toArray()[0]!.n;

const countKv = (storage: DurableObjectStorage): number => storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM _fd_kv').toArray()[0]!.n;

/** Booleans are stored as the 0/1 the schema's boolean columns hold; every other cell binds as it is. */
const bind = (cell: ImportCell): string | number | ArrayBuffer | null => (typeof cell === 'boolean' ? (cell ? 1 : 0) : cell);

/**
 * The operator's import call, against this object's storage. `photos` is the object's own bucket (household/photos.ts), for the
 * byte recount. Nothing is written unless the whole request is valid: a refusal names the rule, never a value.
 */
export async function importTablesOp(storage: DurableObjectStorage, photos: R2Bucket, input: unknown): Promise<ImportTablesResult> {
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'the import request does not match its format' };
  const request = parsed.data;
  const known = appTables(storage);

  if (request.op === 'inspect') {
    const tables = known.map((name) => ({ name, columns: columnsOf(storage, name), count: countRows(storage, name), inserted: 0, dropped: [] }));
    return { ok: true, tables, kv: countKv(storage), photoBytes: null };
  }

  // checked before anything is written: one bad table or row refuses the whole call
  const plan: { name: string; keep: { column: string; index: number }[]; dropped: string[]; rows: ImportCell[][] }[] = [];
  for (const table of request.tables ?? []) {
    if (!known.includes(table.name)) return { ok: false, message: `this household has no table ${table.name}` };
    if (new Set(table.columns).size !== table.columns.length) return { ok: false, message: `the columns of ${table.name} repeat` };
    if (table.rows.some((row) => row.length !== table.columns.length)) return { ok: false, message: `the rows of ${table.name} do not match its columns` };
    const have = new Set(columnsOf(storage, table.name));
    const keep = table.columns.flatMap((column, index) => (have.has(column) ? [{ column, index }] : []));
    const dropped = table.columns.filter((column) => !have.has(column));
    plan.push({ name: table.name, keep, dropped, rows: table.rows });
  }

  const tables: ImportTableResult[] = [];
  storage.transactionSync(() => {
    if (request.clear) {
      for (const name of known) run(storage, `DELETE FROM ${quote(name)}`);
      run(storage, 'DELETE FROM _fd_kv');
    }
    for (const table of plan) {
      if (table.keep.length > 0) {
        const columns = table.keep.map((k) => quote(k.column)).join(', ');
        const marks = table.keep.map(() => '?').join(', ');
        const statement = `INSERT OR REPLACE INTO ${quote(table.name)} (${columns}) VALUES (${marks})`;
        for (const row of table.rows) run(storage, statement, ...table.keep.map((k) => bind(row[k.index]!)));
      }
      tables.push({
        name: table.name,
        columns: table.keep.map((k) => k.column),
        count: countRows(storage, table.name),
        inserted: table.keep.length > 0 ? table.rows.length : 0,
        dropped: table.dropped,
      });
    }
    for (const entry of request.kv ?? []) {
      run(storage, 'INSERT OR REPLACE INTO _fd_kv (key, value, expires_at) VALUES (?, ?, ?)', entry.key, entry.value, entry.expires_at);
    }
  });

  // the recount reads the bucket's listing, so it runs after the transaction, never inside it
  const photoBytes = request.photoBytes ? await recountPhotoBytes(openDb(storage), photos) : null;
  return { ok: true, tables, kv: countKv(storage), photoBytes };
}
