// The household's key-value store: the KVNamespace the app code uses as `CACHE`, kept in the household Durable Object's
// own SQLite (`_fd_kv`), so one household can never read another's entries. Values are text (the app writes JSON) or bytes
// (a share's file): SQLite keeps each in its own storage class, so the value column takes both. Expired rows read as absent;
// the nightly job purges them. A value is limited by the SQLite row size of the object (about 2 MB).

export interface KvListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
}

export interface KvListPage {
  keys: { name: string; expiration?: number }[];
  list_complete: boolean;
  cursor?: string;
}

export type KvValue = string | ArrayBuffer;

/** The sync operations, run against the object's SQLite. */
export class KvStore {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): KvValue | null {
    const row = this.sql.exec<{ value: KvValue; expires_at: number | null }>('SELECT value, expires_at FROM _fd_kv WHERE key = ?', key).toArray()[0];
    if (!row) return null;
    if (row.expires_at !== null && row.expires_at <= this.now()) {
      this.sql.exec('DELETE FROM _fd_kv WHERE key = ?', key);
      return null;
    }
    return row.value;
  }

  /** `expiresAt` is an absolute epoch ms, or null for no expiry. */
  put(key: string, value: KvValue, expiresAt: number | null): void {
    this.sql.exec(
      'INSERT INTO _fd_kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at',
      key,
      value,
      expiresAt,
    );
  }

  delete(key: string): void {
    this.sql.exec('DELETE FROM _fd_kv WHERE key = ?', key);
  }

  /** Live keys under a prefix, in key order. The cursor is the last key returned. */
  list(options: KvListOptions = {}): KvListPage {
    const prefix = options.prefix ?? '';
    const limit = Math.min(Math.max(options.limit ?? 1000, 1), 1000);
    const now = this.now();
    const rows = this.sql
      .exec<{ key: string; expires_at: number | null }>(
        'SELECT key, expires_at FROM _fd_kv WHERE substr(key, 1, ?) = ? AND key > ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?',
        prefix.length,
        prefix,
        options.cursor ?? '',
        now,
        limit + 1,
      )
      .toArray();
    const page = rows.slice(0, limit);
    const list_complete = rows.length <= limit;
    return {
      keys: page.map((r) => (r.expires_at === null ? { name: r.key } : { name: r.key, expiration: Math.floor(r.expires_at / 1000) })),
      list_complete,
      ...(list_complete ? {} : { cursor: page[page.length - 1]!.key }),
    };
  }

  /** Drops expired rows. Returns how many. */
  purgeExpired(): number {
    const cursor = this.sql.exec('DELETE FROM _fd_kv WHERE expires_at IS NOT NULL AND expires_at <= ?', this.now());
    cursor.toArray();
    return cursor.rowsWritten;
  }
}

/** Runs one sync operation against the household's store: inside the object, or from a test reaching into it. */
export type KvRun = <T>(op: (store: KvStore) => T) => Promise<T>;

const TEXT = new TextDecoder();
const BYTES = new TextEncoder();

/** A value as the app asked for it. Text decodes bytes; bytes encode text. */
function asType(value: KvValue, type: string): unknown {
  if (type === 'arrayBuffer') return typeof value === 'string' ? BYTES.encode(value).buffer : value;
  const text = typeof value === 'string' ? value : TEXT.decode(value);
  if (type === 'text') return text;
  if (type === 'json') return JSON.parse(text);
  throw new TypeError(`kv: unsupported read type ${type}`);
}

/** A KVNamespace (the subset the app uses) over a KvRun. Cast once: the app only calls get, put, delete and list. */
export function kvNamespace(run: KvRun): KVNamespace {
  const ns = {
    async get(key: string, options?: string | { type?: string }) {
      const type = typeof options === 'string' ? options : (options?.type ?? 'text');
      const value = await run((s) => s.get(key));
      return value === null ? null : asType(value, type);
    },
    async put(key: string, value: unknown, options?: { expirationTtl?: number; expiration?: number }) {
      let stored: KvValue;
      if (typeof value === 'string') stored = value;
      else if (value instanceof ArrayBuffer) stored = value;
      else if (ArrayBuffer.isView(value)) stored = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
      else throw new TypeError('kv: values are text or bytes');
      const expiresAt = options?.expirationTtl !== undefined ? Date.now() + options.expirationTtl * 1000 : options?.expiration !== undefined ? options.expiration * 1000 : null;
      await run((s) => s.put(key, stored, expiresAt));
    },
    async delete(key: string) {
      await run((s) => s.delete(key));
    },
    async list(options?: KvListOptions) {
      return run((s) => s.list(options));
    },
  };
  return ns as unknown as KVNamespace;
}
