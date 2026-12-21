import type { Db } from '../db/index.ts';
import { gapi, gpaginate, GoogleApiError } from '../google/api.ts';
import type { BackupRecord } from '@fd/shared';
import { householdConnection, KEYS, readAccount, type Connection, type GoogleEnv } from '../google/store.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { loadHousehold } from '../household.ts';
import { dayOf } from '../lib/time.ts';
import { exportDatabase, gzip } from './export.ts';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export const BACKUP_FOLDER = 'Mantle backups';
/** The folder backups went to before the rename: still used, and never created again. */
export const LEGACY_BACKUP_FOLDER = 'Family dashboard backups';
/** Newest backups kept; older ones are deleted after each upload. */
export const KEEP = 30;
const BACKUP_NAME = /^family-dashboard-\d{4}-\d{2}-\d{2}\.json\.gz$/;

export type BackupEnv = GoogleEnv;

export type BackupResult =
  | { status: 'skipped' }
  | { status: 'ok'; file: string; bytes: number; removed: number; files: number }
  | { status: 'failed'; error: string };

/**
 * Nightly backup (called from the scheduled handler): the whole database as gzipped JSON, uploaded to a Drive folder
 * the app created, then older backups beyond KEEP are deleted. Runs on the primary's Google connection. Skipped quietly
 * when that connection is not there. Never throws: the outcome is logged and stored under `google:backup` for Settings.
 */
export async function runBackup(env: BackupEnv, db: Db, now = Date.now()): Promise<BackupResult> {
  // the file is named by the household's day, so it needs the household (none yet: nothing to back up in a named file)
  const household = await loadHousehold(db);
  if (!household) {
    console.log('[backup] skipped: household not set up');
    return { status: 'skipped' };
  }
  const conn = householdConnection(household);
  if (!(await readAccount(env.CACHE, conn))) {
    console.log('[backup] skipped: Google is not connected');
    return { status: 'skipped' };
  }
  try {
    const json = new TextEncoder().encode(JSON.stringify(await exportDatabase(db, now)));
    const gz = await gzip(json);
    const name = `family-dashboard-${dayOf(now, household.timezone)}.json.gz`;
    const folder = await findOrCreateFolder(env, conn);
    await upload(env, conn, folder, name, gz);
    const { removed, kept } = await prune(env, conn, folder);
    await record(env, { at: now, ok: true, file: name, bytes: gz.byteLength, removed, files: kept });
    console.log(`[backup] ok ${name} ${gz.byteLength} bytes, ${removed} old removed`);
    return { status: 'ok', file: name, bytes: gz.byteLength, removed, files: kept };
  } catch (err) {
    const error = err instanceof GoogleNotConnected ? 'not_connected' : err instanceof GoogleApiError ? `google_${err.status}` : 'failed';
    await record(env, { at: now, ok: false, error });
    console.error(`[backup] failed: ${error}`);
    return { status: 'failed', error };
  }
}

/**
 * The backup folder. drive.file only shows files the app created, so this finds the app's own folder by name or
 * creates it. Looked up on each run, so a folder deleted in Drive is simply recreated.
 */
async function findOrCreateFolder(env: GoogleEnv, conn: Connection): Promise<string> {
  for (const name of [BACKUP_FOLDER, LEGACY_BACKUP_FOLDER]) {
    const q = `name = '${name}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const { data } = await gapi<{ files?: { id: string }[] }>(env, conn, {
      service: 'drive',
      url: `${DRIVE}/files?${new URLSearchParams({ q, fields: 'files(id)', spaces: 'drive', pageSize: '10' })}`,
    });
    const existing = data?.files?.[0];
    if (existing) return existing.id;
  }
  const created = await gapi<{ id: string }>(env, conn, {
    service: 'drive',
    method: 'POST',
    url: `${DRIVE}/files?fields=id`,
    body: { name: BACKUP_FOLDER, mimeType: FOLDER_MIME },
  });
  return created.data!.id;
}

/** One multipart/related request: JSON metadata, then the gzip bytes. */
async function upload(env: GoogleEnv, conn: Connection, folder: string, name: string, gz: Uint8Array): Promise<string> {
  const boundary = `fd-${crypto.randomUUID()}`;
  const meta = JSON.stringify({ name, parents: [folder], mimeType: 'application/gzip' });
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.byteLength + gz.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(gz, head.byteLength);
  body.set(tail, head.byteLength + gz.byteLength);
  const { data } = await gapi<{ id: string }>(env, conn, {
    service: 'drive',
    method: 'POST',
    url: `${UPLOAD}?uploadType=multipart&fields=id`,
    raw: { body, contentType: `multipart/related; boundary=${boundary}` },
  });
  return data!.id;
}

/** Deletes backups beyond the newest KEEP. Returns how many were deleted and how many are kept. */
async function prune(env: GoogleEnv, conn: Connection, folder: string): Promise<{ removed: number; kept: number }> {
  const files = await gpaginate<{ id: string; name: string; createdTime: string }>(
    env,
    conn,
    'drive',
    `${DRIVE}/files`,
    {
      q: `'${folder}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,createdTime)',
      orderBy: 'createdTime desc',
      spaces: 'drive',
      pageSize: '100',
    },
    'files',
  );
  const backups = files.filter((f) => BACKUP_NAME.test(f.name)).sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  const stale = backups.slice(KEEP);
  for (const f of stale) await gapi(env, conn, { service: 'drive', method: 'DELETE', url: `${DRIVE}/files/${f.id}`, allow: [404] });
  return { removed: stale.length, kept: backups.length - stale.length };
}

async function record(env: GoogleEnv, rec: BackupRecord): Promise<void> {
  await env.CACHE.put(KEYS.backup, JSON.stringify(rec));
}
