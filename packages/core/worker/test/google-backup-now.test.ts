import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackupNowResponse, GoogleStatus } from '@fd/shared';
import { connectAccount, env, json, resetGoogle, stubGoogle, type Route, type Seen } from './google-fake.ts';
import { anonRequest, frameSignedIn, homeSessionCookie, signedInRequest, workerFetch } from './helpers.ts';
import { randomToken } from '../src/lib/crypto.ts';
import { hashToken } from '../src/auth/session.ts';

const COOLDOWN = 'google:backup-cooldown';

/**
 * A Drive that keeps uploads in memory: the folder lookup, the upload and the prune listing. `failUpload` answers 500
 * to the upload, to test a failed run.
 */
function fakeDrive(opts: { failUpload?: boolean } = {}) {
  const files: { id: string; name: string; createdTime: string }[] = [];
  const uploads: Seen[] = [];
  let seq = 0;
  const route: Route = (s: Seen) => {
    const path = s.url.pathname;
    if (s.method === 'GET' && path === '/drive/v3/files') {
      if ((s.url.searchParams.get('q') ?? '').includes('in parents')) return json({ files });
      return json({ files: [{ id: 'folder-1' }] });
    }
    if (s.method === 'POST' && path === '/upload/drive/v3/files') {
      uploads.push(s);
      if (opts.failUpload) return json({ error: { message: 'backendError' } }, 500);
      const name = /"name":"([^"]+)"/.exec(s.text)![1]!;
      files.push({ id: `file-${++seq}`, name, createdTime: new Date(Date.UTC(2026, 0, 1) + seq * 60_000).toISOString() });
      return json({ id: `file-${seq}` });
    }
    return undefined;
  };
  return { route, uploads };
}

/** A phone session for a kid. Kids have no email, so dev sign-in refuses them; the row is inserted the way the pairing flow leaves it. */
async function kidPhone(memberId: string) {
  const token = randomToken(32);
  const id = await hashToken(token, env.SESSION_KEY);
  const now = Date.now();
  await env.DB.prepare('insert into sessions (id, kind, member_id, device_name, created_at, last_seen_at, expires_at) values (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, 'phone', memberId, 'Kid phone', now, now, now + 86_400_000)
    .run();
  return await homeSessionCookie(token);
}

beforeEach(async () => {
  await resetGoogle();
  await env.CACHE.delete(COOLDOWN);
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/google/backup (back up now)', () => {
  it('an adult on a phone backs up now and gets the file and how many are kept', async () => {
    await connectAccount('morgan@example.com');
    const drive = fakeDrive();
    stubGoogle(drive.route);
    const as = await signedInRequest('morgan');
    const res = await as.post('/api/google/backup', {});
    expect(res.status).toBe(200);
    const body = await as.json<BackupNowResponse>(res);
    expect(body).toEqual({
      ok: true,
      file: expect.stringMatching(/^family-dashboard-\d{4}-\d{2}-\d{2}\.json\.gz$/),
      bytes: expect.any(Number),
      files: 1,
      removed: 0,
    });
    expect(drive.uploads).toHaveLength(1);

    const status = await as.json<GoogleStatus>(await as.get('/api/google/status'));
    expect(status.household.last_backup).toMatchObject({ ok: true, file: body.file, files: 1, removed: 0 });
  });

  it('a second backup within ten minutes is refused with 429, and nothing is uploaded', async () => {
    await connectAccount();
    const drive = fakeDrive();
    stubGoogle(drive.route);
    const as = await signedInRequest('morgan');
    expect((await as.post('/api/google/backup', {})).status).toBe(200);
    const again = await as.post('/api/google/backup', {});
    expect(again.status).toBe(429);
    expect(await again.json()).toMatchObject({ error: 'rate_limited' });
    expect(drive.uploads).toHaveLength(1);
    expect(await env.CACHE.get(COOLDOWN)).not.toBeNull();
  });

  it('a failed upload answers 502, is recorded for Settings, and still starts the ten-minute wait', async () => {
    await connectAccount();
    stubGoogle(fakeDrive({ failUpload: true }).route);
    const as = await signedInRequest('morgan');
    const res = await as.post('/api/google/backup', {});
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'backup_failed' });
    const status = await as.json<GoogleStatus>(await as.get('/api/google/status'));
    expect(status.household.last_backup).toMatchObject({ ok: false, error: 'google_500' });
    expect((await as.post('/api/google/backup', {})).status).toBe(429);
  });

  it('a frame is refused, and so is a kid on a phone', async () => {
    await connectAccount();
    const drive = fakeDrive();
    stubGoogle(drive.route);
    const frame = await frameSignedIn('Kitchen frame');
    expect((await frame.post('/api/google/backup', {})).status).toBe(403);
    const kid = await kidPhone('felix');
    const res = await workerFetch('/api/google/backup', { method: 'POST', body: '{}', headers: { cookie: kid } });
    expect(res.status).toBe(403);
    expect(drive.uploads).toHaveLength(0);
  });

  it('is 409 without a connected Google account, and calls nothing', async () => {
    const g = stubGoogle(() => undefined);
    const as = await signedInRequest('morgan');
    const res = await as.post('/api/google/backup', {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'not_connected' });
    expect(g.seen).toHaveLength(0);
  });

  it('is 401 for an anonymous request', async () => {
    expect((await anonRequest('/api/google/backup', { method: 'POST', body: '{}' })).status).toBe(401);
  });
});
