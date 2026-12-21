// The legacy import, on the operator's side. The single-family deployment is only read: its rows go into the household object
// (household/import.ts, importTables), its photo and drawing objects into the household's prefix of the shared bucket, its kept
// keys into the object's store, and each adult's address into the directory. A request does what its time budget allows and
// returns a cursor for the rest. The cursor holds the step, the position in it and the counts so far, so a resumed run reports
// the whole import.
import { z } from 'zod';
import { MIGRATIONS } from '../../migrations/index.ts';
import type { MigrateHost } from '../front/context.ts';
import type { Directory } from '../tenancy.ts';
import type { HouseholdRpc, HouseholdStatus } from './do.ts';
import type { ImportCell, ImportKv, ImportTablesResult } from './import.ts';
import { householdPrefix } from './photos.ts';

/** Rows read from a legacy table per page, and written into the object per batch (one transaction there). */
export const PAGE_ROWS = 500;
const KV_BATCH = 50;
const OBJECT_PAGE = 500;
const KV_PAGE = 1000;

/** Transient or control-plane tables: sign-in links, pairings and rate counters last minutes; the plan is the control plane's. */
const SKIPPED_TABLES = new Set(['auth_counters', 'pairings', 'signin_links', 'plan_state']);
/** The tables whose `bytes` is the size of their objects (photos: display and thumb; drawings: image and thumb). */
const BYTE_KEYS: Record<string, readonly [string, string]> = {
  photos: ['display_key', 'thumb_key'],
  drawings: ['image_key', 'thumb_key'],
};
/** Written last: the household counts as set up once its settings row lands, so an interrupted import is never "set up". */
const LAST_TABLES = ['members', 'household_settings'];
/** The key-value entries a household keeps. Access tokens expire and are minted again; pairings and test state are not carried. */
const KV_KEEP = new Set(['google:account', 'google:backup', 'google:backup-cooldown', 'lists:migrated']);
const KV_KEEP_PREFIXES = ['google:member:', 'google:notice:', 'google:calendars:', 'google:tasklists:', 'chores-sync:', 'device:', 'share:'];
/** Every migration this build ships, in order. A legacy database must have all of them applied, so its schema is this one. */
const MIGRATION_NAMES = MIGRATIONS.map((m) => m.name);

/** The legacy bindings an import reads. The database is required; the bucket and the key-value store are copied when bound. */
export interface LegacySource {
  db: D1Database;
  photos?: R2Bucket;
  kv?: KVNamespace;
}

export function legacySourceOf(env: { LEGACY_DB?: D1Database; LEGACY_PHOTOS?: R2Bucket; LEGACY_CACHE?: KVNamespace }): LegacySource | null {
  if (!env.LEGACY_DB) return null;
  return { db: env.LEGACY_DB, photos: env.LEGACY_PHOTOS, kv: env.LEGACY_CACHE };
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

// ---- the cursor --------------------------------------------------------------------------------------

const COUNT = z.number().int().min(0);
const ACC = z
  .object({
    tables: z.record(z.string(), COUNT),
    objects: z.object({ listed: COUNT, listedBytes: COUNT, copied: COUNT, skipped: COUNT, copiedBytes: COUNT, missing: COUNT }).strict(),
    kv: z.object({ listed: COUNT, copied: COUNT, skipped: COUNT, byFamily: z.record(z.string(), COUNT) }).strict(),
    photoBytes: COUNT.nullable(),
    claimed: COUNT,
    warnings: z.array(z.string().max(300)).max(100),
  })
  .strict();
const CURSOR = z
  .object({
    v: z.literal(1),
    household_id: z.string().max(64),
    phase: z.enum(['tables', 'objects', 'kv', 'finish']),
    cleared: z.boolean(),
    /** tables: the index of the table in progress, and the last rowid copied from it */
    t: COUNT,
    r: COUNT,
    /** objects and kv: the listing's cursor */
    c: z.string().max(4096).optional(),
    acc: ACC,
  })
  .strict();
export type MigrateCursor = z.infer<typeof CURSOR>;
type Acc = MigrateCursor['acc'];

const emptyAcc = (): Acc => ({
  tables: {},
  objects: { listed: 0, listedBytes: 0, copied: 0, skipped: 0, copiedBytes: 0, missing: 0 },
  kv: { listed: 0, copied: 0, skipped: 0, byFamily: {} },
  photoBytes: null,
  claimed: 0,
  warnings: [],
});

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromBase64Url = (text: string): Uint8Array => {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

/** The cursor as the operator carries it: opaque text, JSON inside. */
export function encodeCursor(cursor: MigrateCursor): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(cursor)));
}

/** The cursor a request carries, or null when it is not one this build wrote. */
export function decodeCursor(text: string): MigrateCursor | null {
  try {
    const parsed = CURSOR.safeParse(JSON.parse(new TextDecoder().decode(fromBase64Url(text))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// ---- the legacy side -----------------------------------------------------------------------------------

const quoteId = (name: string): string => `"${name.replace(/"/g, '""')}"`;

async function legacyMigrations(db: D1Database): Promise<string[]> {
  const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'").first();
  if (!table) return [];
  const rows = await db.prepare('SELECT name FROM d1_migrations ORDER BY id').all<{ name: string }>();
  return rows.results.map((r) => r.name.replace(/\.sql$/, ''));
}

async function legacyTables(db: D1Database): Promise<string[]> {
  const rows = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 3) <> '_cf' AND name <> 'd1_migrations' ORDER BY name")
    .all<{ name: string }>();
  return rows.results.map((r) => r.name);
}

async function legacyColumns(db: D1Database, table: string): Promise<string[]> {
  const rows = await db.prepare(`PRAGMA table_info(${quoteId(table)})`).all<{ name: string }>();
  return rows.results.map((r) => r.name);
}

async function legacyCount(db: D1Database, table: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${quoteId(table)}`).first<{ n: number }>();
  return row?.n ?? 0;
}

interface LegacyMember {
  id: string;
  kid: number;
  email: string | null;
  archived_at: number | null;
}

interface LegacyCheck {
  /** Refusals: nothing is written while any is left. Each names a rule, never a value. */
  problems: string[];
  /** Things the operator should read in the report. */
  warnings: string[];
  adults: { member_id: string; email: string }[];
  householdName: string;
}

/** What this import can read: every migration applied, the household's settings and members, and an owner who can sign in. */
async function checkLegacy(db: D1Database, ownerEmail: string): Promise<LegacyCheck> {
  const problems: string[] = [];
  const applied = await legacyMigrations(db);
  if (applied.length > MIGRATION_NAMES.length) problems.push('the legacy database has migrations this build does not know');
  const wrong = applied.findIndex((name, i) => i < MIGRATION_NAMES.length && name !== MIGRATION_NAMES[i]);
  if (wrong >= 0) problems.push(`legacy migration ${wrong + 1} is ${applied[wrong]}, this build has ${MIGRATION_NAMES[wrong]}`);
  if (applied.length < MIGRATION_NAMES.length) {
    problems.push(`the legacy database has ${applied.length} of ${MIGRATION_NAMES.length} migrations applied: apply the rest to it first`);
  }
  if (problems.length) return { problems, warnings: [], adults: [], householdName: '' };

  const settings = await db.prepare('SELECT name, primary_member FROM household_settings WHERE id = 1').first<{ name: string; primary_member: string }>();
  const members = (await db.prepare('SELECT id, kid, email, archived_at FROM members').all<LegacyMember>()).results;
  if (!settings) problems.push('the legacy database has no household settings');
  if (members.length === 0) problems.push('the legacy database has no members');
  const adults = members
    .filter((m) => !m.kid && m.email && m.archived_at === null)
    .map((m) => ({ member_id: m.id, email: m.email!.trim().toLowerCase() }));
  if (adults.length === 0) problems.push('the legacy database has no adult with an email to sign in with');
  if (!adults.some((a) => a.email === ownerEmail)) problems.push('the owner is not an adult with an email in the legacy database');

  const warnings: string[] = [];
  // the schema declares no foreign keys, so the one reference the settings make is checked here
  if (settings && !members.some((m) => m.id === settings.primary_member)) warnings.push('the legacy primary member is not one of its members');
  return { problems, warnings, adults, householdName: settings?.name ?? '' };
}

interface LegacyRow {
  __rowid: number;
  [column: string]: unknown;
}

async function readPage(db: D1Database, table: string, columns: string[], after: number): Promise<{ rows: LegacyRow[]; last: number }> {
  const select = columns.map(quoteId).join(', ');
  const rows = (
    await db
      .prepare(`SELECT rowid AS __rowid${select ? `, ${select}` : ''} FROM ${quoteId(table)} WHERE rowid > ? ORDER BY rowid LIMIT ?`)
      .bind(after, PAGE_ROWS)
      .all<LegacyRow>()
  ).results;
  return { rows, last: rows.length ? rows[rows.length - 1]!.__rowid : after };
}

interface TablePlan {
  /** the legacy columns read */
  select: string[];
  /** the columns written: the read ones, plus `bytes` when it is recomputed */
  write: string[];
  /** legacy columns this build has no column for */
  dropped: number;
  bytes: readonly [string, string] | null;
}

function planOf(name: string, legacyCols: string[], targetCols: string[]): TablePlan {
  const target = new Set(targetCols);
  const select = legacyCols.filter((c) => target.has(c));
  const bytes = BYTE_KEYS[name] ?? null;
  const write = bytes && target.has('bytes') && !select.includes('bytes') ? [...select, 'bytes'] : select;
  return { select, write, dropped: legacyCols.length - select.length, bytes };
}

const sizeOf = async (bucket: R2Bucket, key: unknown): Promise<number | null> => {
  if (typeof key !== 'string') return null;
  const object = await bucket.head(key);
  return object ? object.size : null;
};

/** The values of one legacy row in the order the plan writes them. Photo and drawing `bytes` are the sizes of their objects. */
async function valuesOf(row: LegacyRow, plan: TablePlan, bucket: R2Bucket | undefined, acc: Acc): Promise<ImportCell[]> {
  let bytes: number | null = null;
  if (plan.bytes && bucket) {
    const sizes = await Promise.all(plan.bytes.map((key) => sizeOf(bucket, row[key])));
    if (sizes.some((s) => s === null)) acc.objects.missing += 1;
    bytes = sizes.reduce<number>((sum, s) => sum + (s ?? 0), 0);
  }
  return plan.write.map((column) => {
    if (column === 'bytes' && bytes !== null) return bytes;
    const value = row[column];
    return value === undefined ? null : (value as ImportCell);
  });
}

// ---- the key-value entries ----------------------------------------------------------------------------

/** The family of a key without its ids (`google:member`, `device`): what a count of skipped keys groups by. */
export function kvFamily(key: string): string {
  if (key.startsWith('google:')) {
    const second = key.indexOf(':', 'google:'.length);
    return second < 0 ? key : key.slice(0, second);
  }
  const first = key.indexOf(':');
  return first < 0 ? key : key.slice(0, first);
}

/** Whether a household keeps a legacy key. Anything else is not copied and is counted by family. */
export function kvKept(key: string): boolean {
  return KV_KEEP.has(key) || KV_KEEP_PREFIXES.some((prefix) => key.startsWith(prefix));
}

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
/** A stored value as text when it is valid UTF-8, bytes otherwise. */
function asStored(raw: ArrayBuffer): string | ArrayBuffer {
  try {
    return UTF8.decode(raw);
  } catch {
    return raw;
  }
}

// ---- the run -------------------------------------------------------------------------------------------

/** The report of one request. Counts and rule names only: no address, no key value, no row. */
export interface MigrationReport {
  household_id: string;
  dry_run: boolean;
  replace: boolean;
  phase: MigrateCursor['phase'] | 'done';
  /** the tables copied: rows in the legacy table, rows in the household after the copy (null on a dry run) */
  tables: { name: string; legacy: number; imported: number | null; match: boolean | null }[];
  /** legacy tables this build has no table for */
  not_copied: string[];
  objects: { listed: number; listed_bytes: number; copied: number; copied_bytes: number; skipped: number; missing: number };
  kv: { listed: number; copied: number; skipped: number; skipped_by_family: Record<string, number> };
  accounts: { adults: number; claimed: number };
  photo_bytes: number | null;
  /** true when every copied table holds as many rows as its legacy table; null until the run is done, and on a dry run */
  counts_match: boolean | null;
  warnings: string[];
}

export interface MigrateInput {
  householdId: string;
  ownerEmail: string;
  dryRun: boolean;
  replace: boolean;
  budgetMs: number;
  /** null on the first request; the cursor the previous request returned otherwise */
  cursor: MigrateCursor | null;
  legacy: LegacySource;
  /** LEGACY_HOUSEHOLD_ID: the household a legacy sign-in cookie reaches. A warning when it names another one. */
  legacyHouseholdId?: string;
  target: Pick<HouseholdRpc, 'importTables' | 'status'>;
  /** The shared bucket. Objects are written under the household's prefix (household/photos.ts). */
  photos: R2Bucket;
  directory: Directory;
  /** The host's part: the control plane's record and plan (apps/cloud). */
  host: MigrateHost;
}

export type MigrateOutcome =
  | { kind: 'refused'; status: 400 | 409 | 422 | 503; error: string; problems?: string[] }
  | { kind: 'progress'; cursor: string; report: MigrationReport }
  | { kind: 'done'; report: MigrationReport }
  | { kind: 'failed'; error: string; detail: string; cursor: string; report: MigrationReport };

const refused = (status: 400 | 409 | 422 | 503, error: string, problems?: string[]): MigrateOutcome => ({
  kind: 'refused',
  status,
  error,
  ...(problems ? { problems } : {}),
});

export async function runMigration(input: MigrateInput): Promise<MigrateOutcome> {
  const { householdId, legacy, target, directory, host } = input;
  if (input.cursor && input.cursor.household_id !== householdId) return refused(400, 'cursor_mismatch');
  const resumed = input.cursor !== null;
  const cursor: MigrateCursor = input.cursor ?? { v: 1, household_id: householdId, phase: 'tables', cleared: false, t: 0, r: 0, acc: emptyAcc() };
  const acc = cursor.acc;
  const started = Date.now();
  // a request completes at least one page, batch or object page before it returns a cursor, so a resumed run always moves on
  let steps = 0;
  const over = () => steps > 0 && Date.now() - started >= input.budgetMs;

  const check = await checkLegacy(legacy.db, input.ownerEmail);
  if (check.problems.length) return refused(422, 'legacy_invalid', check.problems);

  let inspected: ImportTablesResult;
  let status: HouseholdStatus;
  try {
    inspected = await target.importTables({ op: 'inspect' });
    status = await target.status();
  } catch (err) {
    console.error('[migrate] household unavailable', errorName(err));
    return refused(503, 'household_unavailable');
  }
  if (!inspected.ok || !status.available) return refused(503, 'household_unavailable');
  if (!resumed) {
    if (status.setUp && !input.replace) return refused(409, 'already_set_up');
    const refusal = await host.precheck(householdId);
    if (refusal) return refused(409, 'household_refused', [refusal]);
    for (const adult of check.adults) {
      const placed = await directory.lookup(adult.email);
      if (placed && placed.household_id !== householdId) return refused(409, 'email_in_use');
    }
  }

  // the object's own tables: what the legacy rows are written into. Each copied table is in the object and in the legacy database.
  const targetColumns = new Map(inspected.tables.map((t) => [t.name, t.columns] as const));
  const legacyNames = await legacyTables(legacy.db);
  const copiedNames = legacyNames.filter((n) => targetColumns.has(n) && !SKIPPED_TABLES.has(n));
  const notCopied = legacyNames.filter((n) => !targetColumns.has(n) && !SKIPPED_TABLES.has(n));
  const order = [...copiedNames.filter((n) => !LAST_TABLES.includes(n)), ...LAST_TABLES.filter((n) => copiedNames.includes(n))];
  const plans = new Map<string, TablePlan>();
  const legacyRows = new Map<string, number>();
  for (const name of order) {
    plans.set(name, planOf(name, await legacyColumns(legacy.db, name), targetColumns.get(name)!));
    legacyRows.set(name, await legacyCount(legacy.db, name));
  }

  const warnings: string[] = [...check.warnings];
  if (input.legacyHouseholdId !== householdId) warnings.push('legacy sign-in cookies reach this household only once LEGACY_HOUSEHOLD_ID names it');
  if (!legacy.photos) warnings.push('no legacy photo bucket is bound: no objects are copied and photo bytes keep their legacy values');
  if (!legacy.kv) warnings.push('no legacy key-value store is bound: no keys are copied');
  for (const name of notCopied) warnings.push(`legacy table ${name} has no table in this build: its rows are not copied`);

  const report = (done: boolean): MigrationReport => {
    const tables = order.map((name) => {
      const legacyCount_ = legacyRows.get(name) ?? 0;
      const imported = input.dryRun || !(name in acc.tables) ? null : acc.tables[name]!;
      return { name, legacy: legacyCount_, imported, match: done && imported !== null ? imported === legacyCount_ : null };
    });
    return {
      household_id: householdId,
      dry_run: input.dryRun,
      replace: input.replace,
      phase: done ? 'done' : cursor.phase,
      tables,
      not_copied: notCopied,
      objects: {
        listed: acc.objects.listed,
        listed_bytes: acc.objects.listedBytes,
        copied: acc.objects.copied,
        copied_bytes: acc.objects.copiedBytes,
        skipped: acc.objects.skipped,
        missing: acc.objects.missing,
      },
      kv: { listed: acc.kv.listed, copied: acc.kv.copied, skipped: acc.kv.skipped, skipped_by_family: acc.kv.byFamily },
      accounts: { adults: check.adults.length, claimed: acc.claimed },
      photo_bytes: acc.photoBytes,
      counts_match: done && !input.dryRun ? tables.every((t) => t.match === true) : null,
      warnings: [...new Set([...warnings, ...acc.warnings])],
    };
  };
  const progress = (): MigrateOutcome => ({ kind: 'progress', cursor: encodeCursor(cursor), report: report(false) });

  try {
    if (cursor.phase === 'tables') {
      if (!input.dryRun) {
        if (input.replace && !cursor.cleared) {
          const cleared = await target.importTables({ op: 'write', clear: true });
          if (!cleared.ok) throw new Error('the household refused the clear');
          cursor.cleared = true;
        }
        for (; cursor.t < order.length; cursor.t++, cursor.r = 0) {
          const name = order[cursor.t]!;
          const plan = plans.get(name)!;
          if (plan.write.length === 0) continue;
          if (plan.dropped > 0) acc.warnings.push(`${name}: ${plan.dropped} legacy columns have no column in this build and are not copied`);
          for (;;) {
            if (over()) return progress();
            const page = await readPage(legacy.db, name, plan.select, cursor.r);
            const rows: ImportCell[][] = [];
            for (const row of page.rows) rows.push(await valuesOf(row, plan, legacy.photos, acc));
            const wrote = await target.importTables({ op: 'write', tables: [{ name, columns: plan.write, rows }] });
            if (!wrote.ok) throw new Error('the household refused a batch');
            acc.tables[name] = wrote.tables[0]!.count;
            cursor.r = page.last;
            steps += 1;
            if (page.rows.length < PAGE_ROWS) break;
          }
        }
      }
      cursor.phase = 'objects';
      cursor.r = 0;
      cursor.c = undefined;
    }

    if (cursor.phase === 'objects') {
      const prefix = householdPrefix(householdId);
      if (legacy.photos) {
        for (;;) {
          const page = await legacy.photos.list({ cursor: cursor.c, limit: OBJECT_PAGE });
          for (const object of page.objects) {
            acc.objects.listed += 1;
            acc.objects.listedBytes += object.size;
            if (input.dryRun) continue;
            // idempotent: an object already there with the same etag is skipped, so a resumed run copies nothing twice
            const there = await input.photos.head(prefix + object.key);
            if (there && there.etag === object.etag) {
              acc.objects.skipped += 1;
              continue;
            }
            const source = await legacy.photos.get(object.key);
            if (!source) continue; // removed since the listing
            const body = await source.arrayBuffer();
            await input.photos.put(prefix + object.key, body, { httpMetadata: source.httpMetadata });
            acc.objects.copied += 1;
            acc.objects.copiedBytes += body.byteLength;
          }
          steps += 1;
          cursor.c = page.truncated ? page.cursor : undefined;
          if (!page.truncated) break;
          if (over()) return progress();
        }
      }
      cursor.phase = 'kv';
      cursor.c = undefined;
    }

    if (cursor.phase === 'kv') {
      if (legacy.kv) {
        const now = Date.now();
        for (;;) {
          const page = await legacy.kv.list({ cursor: cursor.c, limit: KV_PAGE });
          let batch: ImportKv[] = [];
          for (const key of page.keys) {
            acc.kv.listed += 1;
            if (!kvKept(key.name)) {
              acc.kv.skipped += 1;
              const family = kvFamily(key.name);
              acc.kv.byFamily[family] = (acc.kv.byFamily[family] ?? 0) + 1;
              continue;
            }
            // KV lists expiry in seconds; the object's store keeps milliseconds
            const expires = key.expiration === undefined ? null : key.expiration * 1000;
            if (expires !== null && expires <= now) {
              acc.kv.skipped += 1;
              continue;
            }
            if (input.dryRun) continue;
            const raw = await legacy.kv.get(key.name, 'arrayBuffer');
            if (raw === null) {
              acc.kv.skipped += 1;
              continue;
            }
            batch.push({ key: key.name, value: asStored(raw), expires_at: expires });
            if (batch.length >= KV_BATCH) {
              await writeKv(target, batch);
              acc.kv.copied += batch.length;
              batch = [];
            }
          }
          if (batch.length) {
            await writeKv(target, batch);
            acc.kv.copied += batch.length;
          }
          steps += 1;
          cursor.c = page.list_complete ? undefined : page.cursor;
          if (page.list_complete) break;
          if (over()) return progress();
        }
      }
      cursor.phase = 'finish';
      cursor.c = undefined;
    }

    if (cursor.phase === 'finish') {
      if (!input.dryRun) {
        // the photo total, from the objects now in the household's bucket
        const counted = await target.importTables({ op: 'write', photoBytes: true });
        if (!counted.ok) throw new Error('the household did not count its photos');
        acc.photoBytes = counted.photoBytes;
        // each adult's address: the directory says which household it signs in to. A race that another household won is refused,
        // and this run's claims are released.
        const claimed: string[] = [];
        for (const adult of check.adults) {
          if ((await directory.claim(adult.email, householdId, adult.member_id)) === 'taken') {
            for (const email of claimed) await directory.release(email, householdId);
            return refused(409, 'email_in_use');
          }
          claimed.push(adult.email);
        }
        acc.claimed = claimed.length;
        await host.finish({ householdId, name: check.householdName, ownerEmail: input.ownerEmail });
      }
      return { kind: 'done', report: report(true) };
    }
    return progress();
  } catch (err) {
    // the cursor is the last step that completed: a re-run from it repeats at most the step that failed
    console.error('[migrate] step failed', errorName(err));
    return { kind: 'failed', error: 'migrate_failed', detail: errorName(err), cursor: encodeCursor(cursor), report: report(false) };
  }
}

async function writeKv(target: Pick<HouseholdRpc, 'importTables'>, entries: ImportKv[]): Promise<void> {
  const wrote = await target.importTables({ op: 'write', kv: entries });
  if (!wrote.ok) throw new Error('the household refused a batch of keys');
}
