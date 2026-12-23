import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '../src/db/index.ts';
import { BACKUP_FOLDER, KEEP, runBackup } from '../src/backup/drive.ts';
import { exportDatabase, gzip, tableNames } from '../src/backup/export.ts';
import { clearAccount, KEYS } from '../src/google/store.ts';
import { connectAccount, empty, env, json, PRIMARY, resetGoogle, stubGoogle, type Route, type Seen } from './google-fake.ts';

/** 2026-10-12 15:20 Toronto (19:20 UTC) and the days after it. */
const NOW = Date.UTC(2026, 9, 12, 19, 20);
const day = (n: number) => NOW + n * 86_400_000;
const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  createdTime: string;
  body?: Uint8Array;
}

/** An in-memory Drive: folder lookup by name, children by parent, multipart upload, delete. */
function fakeDrive(opts: { failUpload?: boolean } = {}) {
  const files: FakeFile[] = [];
  let seq = 0;
  const route: Route = async (s: Seen) => {
    const path = s.url.pathname;
    if (s.method === 'GET' && path === '/drive/v3/files') {
      const q = s.url.searchParams.get('q') ?? '';
      const parent = /^'([^']+)' in parents/.exec(q)?.[1];
      const list = parent
        ? files.filter((f) => f.parents.includes(parent))
        : files.filter((f) => f.mimeType === FOLDER_MIME && f.name === BACKUP_FOLDER);
      return json({ files: list.map((f) => ({ id: f.id, name: f.name, createdTime: f.createdTime })) });
    }
    if (s.method === 'POST' && path === '/drive/v3/files') {
      const meta = JSON.parse(s.text) as { name: string; mimeType: string };
      const f = { id: `folder-${++seq}`, name: meta.name, mimeType: meta.mimeType, parents: [], createdTime: stamp(++seq) };
      files.push(f);
      return json({ id: f.id });
    }
    if (s.method === 'POST' && path === '/upload/drive/v3/files') {
      if (opts.failUpload) return json({ error: { message: 'backendError' } }, 500);
      const boundary = /boundary=(.+)$/.exec(s.headers.get('content-type') ?? '')![1]!;
      const meta = JSON.parse(/\{[^]*?\}(?=\r\n--)/.exec(s.text)![0]!) as { name: string; parents: string[] };
      const marker = new TextEncoder().encode('Content-Type: application/gzip\r\n\r\n');
      const start = indexOf(s.bytes, marker) + marker.length;
      const tail = new TextEncoder().encode(`\r\n--${boundary}--`).length;
      const f: FakeFile = {
        id: `file-${++seq}`,
        name: meta.name,
        mimeType: 'application/gzip',
        parents: meta.parents,
        createdTime: stamp(++seq),
        body: s.bytes.slice(start, s.bytes.length - tail),
      };
      files.push(f);
      return json({ id: f.id });
    }
    const del = /^\/drive\/v3\/files\/(.+)$/.exec(path);
    if (s.method === 'DELETE' && del) {
      const i = files.findIndex((f) => f.id === del[1]);
      if (i < 0) return empty(404);
      files.splice(i, 1);
      return empty(204);
    }
    return undefined;
  };
  return { route, files, backups: (folder: string) => files.filter((f) => f.parents.includes(folder)) };
}

/** Creation order as an ISO time, so the newest file sorts last. */
const stamp = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();

function indexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

const gunzipText = (bytes: Uint8Array) =>
  new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();

const db = () => getDb(env.DB);

beforeEach(async () => {
  await resetGoogle();
  await env.DB.prepare('DELETE FROM list_meta').run();
});
afterEach(() => vi.restoreAllMocks());

describe('database export', () => {
  it('lists user tables and leaves out SQLite and Cloudflare internals', async () => {
    const names = await tableNames(db());
    expect(names).toContain('list_meta');
    expect(names.some((n) => /^(sqlite_|_cf_|d1_)/.test(n))).toBe(false);
  });

  it('leaves out sign-in state: sessions, pairings, sign-in links and rate-limit counters', async () => {
    const names = await tableNames(db());
    for (const t of ['sessions', 'pairings', 'signin_links', 'auth_counters', 'login_codes', 'mail_outbox']) {
      expect(names, t).not.toContain(t);
    }
    const exported = await exportDatabase(db(), NOW);
    for (const t of ['sessions', 'pairings', 'signin_links', 'auth_counters']) {
      expect(exported.tables, t).not.toHaveProperty(t);
    }
  });

  it('exports every row of every table as JSON, with a timestamp', async () => {
    await env.DB.prepare('INSERT INTO list_meta (list_id, kind, color, emoji) VALUES (?, ?, ?, ?)').bind('L1', 'shopping', '#3D74F2', '🛒').run();
    const exported = await exportDatabase(db(), NOW);
    expect(exported.exported_at).toBe(new Date(NOW).toISOString());
    expect(exported.tables.list_meta).toEqual([{ list_id: 'L1', kind: 'shopping', color: '#3D74F2', emoji: '🛒' }]);
  });
});

describe('gzip', () => {
  it('round trips through DecompressionStream', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ hello: 'world'.repeat(200) }));
    const gz = await gzip(bytes);
    expect(gz.byteLength).toBeLessThan(bytes.byteLength);
    expect(await gunzipText(gz)).toBe(new TextDecoder().decode(bytes));
  });
});

describe('nightly backup to Drive', () => {
  it('skips quietly and calls nothing when Google is not connected', async () => {
    await clearAccount(env.CACHE, PRIMARY.member);
    const g = stubGoogle(() => undefined);
    expect(await runBackup(env, db(), NOW)).toEqual({ status: 'skipped' });
    expect(g.seen).toHaveLength(0);
  });

  it('uploads the whole database as gzipped JSON into the app folder and records the result', async () => {
    await connectAccount();
    await env.DB.prepare('INSERT INTO list_meta (list_id, kind, color, emoji) VALUES (?, ?, ?, ?)').bind('L1', 'shopping', null, null).run();
    const drive = fakeDrive();
    stubGoogle(drive.route);

    const result = await runBackup(env, db(), NOW);
    expect(result).toEqual({ status: 'ok', file: 'family-dashboard-2026-10-12.json.gz', bytes: expect.any(Number), removed: 0, files: 1 });

    const folder = drive.files.find((f) => f.mimeType === FOLDER_MIME)!;
    expect(folder.name).toBe('Mantle backups');
    const file = drive.files.find((f) => f.mimeType === 'application/gzip')!;
    expect(file.name).toBe('family-dashboard-2026-10-12.json.gz');
    expect(file.parents).toEqual([folder.id]);

    const backup = JSON.parse(await gunzipText(file.body!)) as { exported_at: string; tables: Record<string, unknown[]> };
    expect(backup.exported_at).toBe(new Date(NOW).toISOString());
    expect(backup.tables.list_meta).toEqual([{ list_id: 'L1', kind: 'shopping', color: null, emoji: null }]);
    expect(Object.keys(backup.tables)).not.toContain('d1_migrations');

    expect(await env.CACHE.get(KEYS.backup, 'json')).toMatchObject({ ok: true, file: 'family-dashboard-2026-10-12.json.gz' });
    expect(await env.CACHE.get(KEYS.backup, 'json')).toMatchObject({ ok: true, removed: 0, files: 1 });
  });

  it('creates the folder once and reuses it on later runs', async () => {
    await connectAccount();
    const drive = fakeDrive();
    stubGoogle(drive.route);
    await runBackup(env, db(), day(0));
    await runBackup(env, db(), day(1));
    expect(drive.files.filter((f) => f.mimeType === FOLDER_MIME)).toHaveLength(1);
    expect(drive.files.filter((f) => f.mimeType === 'application/gzip')).toHaveLength(2);
  });

  it('keeps the newest 30 backups and deletes the rest', async () => {
    expect(KEEP).toBe(30);
    await connectAccount();
    const drive = fakeDrive();
    stubGoogle(drive.route);

    let last;
    for (let i = 0; i < 32; i++) last = await runBackup(env, db(), day(i));
    expect(last).toMatchObject({ status: 'ok', removed: 1, files: KEEP });

    const folder = drive.files.find((f) => f.mimeType === FOLDER_MIME)!.id;
    const names = drive.backups(folder).map((f) => f.name).sort();
    expect(names).toHaveLength(30);
    expect(names[0]).toBe('family-dashboard-2026-10-14.json.gz');
    expect(names[29]).toBe('family-dashboard-2026-11-12.json.gz');
  }, 15_000);

  it('records a short error code when the upload fails, and never throws', async () => {
    await connectAccount();
    const drive = fakeDrive({ failUpload: true });
    stubGoogle(drive.route);
    const result = await runBackup(env, db(), NOW);
    expect(result).toEqual({ status: 'failed', error: 'google_500' });
    expect(await env.CACHE.get(KEYS.backup, 'json')).toMatchObject({ ok: false, error: 'google_500' });
  });
});
