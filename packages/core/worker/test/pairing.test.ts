import { beforeEach, describe, expect, it } from 'vitest';
import type { MeResponse, PairPollResponse, PairPreviewResponse, PairStartResponse } from '@fd/shared';
import { env, signedInRequest, workerFetch } from './helpers.ts';
import { cookieOf, freshIp, lobbyExec, lobbyRows, resetAuthTables } from './auth-util.ts';
import { exports } from 'cloudflare:workers';

beforeEach(resetAuthTables);

const UA_FRAME = 'Mozilla/5.0 (Linux; Android 12; wv) Chrome/106.0 Safari/537.36';
const UA_LAPTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

/**
 * A new device (a frame from /pair, or another phone or laptop from /signin/device): start a pairing as its page
 * does and keep the secret cookie. `claim` and `poll` carry the same cookie.
 */
async function startDevice(from: 'pair' | 'signin' = 'pair', ua = UA_FRAME) {
  const res = await workerFetch('/api/auth/pair/start', { method: 'POST', body: JSON.stringify({ from }), headers: { 'cf-connecting-ip': freshIp(), 'user-agent': ua } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as PairStartResponse;
  const cookie = cookieOf(res, 'pair')!;
  expect(cookie).toBeTruthy();
  const device = (path: string, init: RequestInit = {}) => workerFetch(path, { ...init, headers: { ...(init.headers as object), cookie, 'cf-connecting-ip': freshIp(), 'user-agent': ua } });
  return {
    body,
    cookie,
    set: res.headers.get('set-cookie')!,
    poll: async () => (await (await device('/api/auth/pair/poll')).json()) as PairPollResponse,
    claim: () => device('/api/auth/pair/claim', { method: 'POST', body: '{}' }),
  };
}

describe('frame pairing (/pair)', () => {
  it('start: 6-digit code, HttpOnly secret cookie, QR link to the approve screen, 10-minute expiry', async () => {
    const f = await startDevice('pair');
    expect(f.body.code).toMatch(/^\d{6}$/);
    expect(f.body.qr_url).toBe(`/pair/approve?code=${f.body.code}`);
    expect(f.body.expires_at - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(f.body.expires_at - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(f.set).toContain('HttpOnly');
    expect(f.set).toContain('SameSite=Strict');
    expect(f.body).not.toHaveProperty('secret');
  });

  it('approve as a frame then claim gives a 1-year frame session, once', async () => {
    const f = await startDevice('pair');
    expect(await f.poll()).toEqual({ status: 'pending' });
    const morgan = await signedInRequest('morgan');
    const preview = await morgan.json<PairPreviewResponse>(await morgan.get(`/api/auth/pair/preview?code=${f.body.code}`));
    expect(preview.user_agent).toBe('Android WebView');
    expect(preview.approx_location).toBe('Unknown');
    expect(preview.created_at).toBeGreaterThan(0);
    expect(preview.default_kind).toBe('frame');
    expect((await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame', device_name: 'Kitchen frame' })).status).toBe(200);
    expect(await f.poll()).toEqual({ status: 'approved' });
    const claim = await f.claim();
    expect(claim.status).toBe(200);
    const set = claim.headers.get('set-cookie')!;
    expect(set).toMatch(/session=home\.[0-9a-f]{16}\.[0-9a-f]{64}/);
    expect(set).toContain('Max-Age=31536000');
    const sessionCookie = cookieOf(claim, 'session')!;
    const me = await (await workerFetch('/api/auth/me', { headers: { cookie: sessionCookie } })).json();
    expect(me).toMatchObject({ kind: 'frame', member_id: null, device_name: 'Kitchen frame' });
    expect((await workerFetch('/api/household', { headers: { cookie: sessionCookie } })).status).toBe(200);
    // second claim fails; the code cannot be approved again
    expect((await f.claim()).status).toBe(400);
    expect((await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame', device_name: 'Again' })).status).toBe(404);
    const row = await env.DB.prepare("select kind from sessions where kind = 'frame'").first();
    expect(row).toBeTruthy();
  });

  it('claim without the secret cookie fails, even for someone who read the code', async () => {
    const f = await startDevice('pair');
    const morgan = await signedInRequest('morgan');
    await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame', device_name: 'Kitchen' });
    const nocookie = await workerFetch('/api/auth/pair/claim', { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': freshIp() } });
    expect(nocookie.status).toBe(400);
    const wrong = await workerFetch('/api/auth/pair/claim', { method: 'POST', body: '{}', headers: { cookie: `pair=${'0'.repeat(64)}`, 'cf-connecting-ip': freshIp() } });
    expect(wrong.status).toBe(400);
    expect(wrong.headers.get('set-cookie') ?? '').not.toContain('session=');
    expect(await f.poll()).toEqual({ status: 'approved' }); // the real frame can still claim
    expect((await f.claim()).status).toBe(200);
  });

  it('claim before approval fails', async () => {
    const f = await startDevice('pair');
    expect((await f.claim()).status).toBe(400);
  });

  it('expired codes cannot be previewed, approved or claimed', async () => {
    const f = await startDevice('pair');
    const morgan = await signedInRequest('morgan');
    await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame', device_name: 'Kitchen' });
    await lobbyExec('UPDATE pairings SET expires_at = ?', Date.now() - 1);
    expect(await f.poll()).toEqual({ status: 'expired' });
    expect((await f.claim()).status).toBe(400);
    const g = await startDevice('pair');
    await lobbyExec("UPDATE pairings SET expires_at = ? WHERE status = 'pending'", Date.now() - 1);
    expect((await morgan.get(`/api/auth/pair/preview?code=${g.body.code}`)).status).toBe(404);
    expect((await morgan.post('/api/auth/pair/approve', { code: g.body.code, kind: 'frame', device_name: 'x' })).status).toBe(404);
  });

  it('only a signed-in member phone can approve; frames and strangers cannot', async () => {
    const f = await startDevice('pair');
    const anon = await workerFetch('/api/auth/pair/approve', { method: 'POST', body: JSON.stringify({ code: f.body.code, kind: 'frame', device_name: 'x' }), headers: { 'cf-connecting-ip': freshIp() } });
    expect(anon.status).toBe(401);
    // a frame session is not allowed to approve other frames
    const morgan = await signedInRequest('morgan');
    await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame', device_name: 'Kitchen' });
    const frameCookie = cookieOf(await f.claim(), 'session')!;
    const g = await startDevice('pair');
    const res = await workerFetch('/api/auth/pair/approve', { method: 'POST', body: JSON.stringify({ code: g.body.code, kind: 'frame', device_name: 'Hall' }), headers: { cookie: frameCookie } });
    expect(res.status).toBe(403);
  });

  it('validates input', async () => {
    const morgan = await signedInRequest('morgan');
    expect((await morgan.post('/api/auth/pair/approve', { code: 'abc', kind: 'frame', device_name: 'x' })).status).toBe(400);
    expect((await morgan.post('/api/auth/pair/approve', { code: '123456', kind: 'frame', device_name: '' })).status).toBe(400);
    expect((await morgan.post('/api/auth/pair/approve', { code: '123456', device_name: 'x' })).status).toBe(400); // no kind
    expect((await morgan.post('/api/auth/pair/approve', { code: '123456', kind: 'admin' })).status).toBe(400);
    expect((await morgan.get('/api/auth/pair/preview?code=12')).status).toBe(400);
    expect((await morgan.post('/api/auth/pair/approve', { code: '999999', kind: 'phone' })).status).toBe(404);
  });

  it('stores the code and secret only as hashes', async () => {
    const f = await startDevice('pair');
    const secret = f.cookie.split('=')[1]!;
    const [row] = await lobbyRows<{ code_hash: string; secret_hash: string }>('SELECT code_hash, secret_hash FROM pairings');
    expect(row!.secret_hash).not.toBe(secret);
    expect(row!.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(f.body.code);
  });

  it('caps pending pairings at 500 for the whole lobby', async () => {
    const now = Date.now();
    await lobbyExec(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 499)
       INSERT INTO pairings (id, code_hash, secret_hash, status, started_from, created_at, expires_at)
       SELECT 'p' || i, 'c' || i, 's' || i, 'pending', 'pair', ?, ? FROM n`,
      now,
      now + 60_000,
    );
    const capped = await workerFetch('/api/auth/pair/start', { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': freshIp() } });
    expect(capped.status).toBe(429);
    expect(await capped.json()).toMatchObject({ error: 'too_many_pairings' });
  });

  it('starts from one address are not held below the local burst: PAIR_LIMIT is 1000 a minute in env.local (production is 10: rate-limits.test.ts)', async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 14; i++) statuses.push((await workerFetch('/api/auth/pair/start', { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': ip } })).status);
    expect(statuses).toEqual(Array(14).fill(200));
  });

  it('the preview shows cf city and country when present', async () => {
    const worker = exports.default;
    const req = new Request('http://localhost/api/auth/pair/start', { method: 'POST', body: '{}', headers: { origin: 'http://localhost', 'content-type': 'application/json', 'cf-connecting-ip': freshIp() }, cf: { city: 'Toronto', country: 'CA' } } as RequestInit);
    const res = await worker.fetch(req);
    const body = (await res.json()) as PairStartResponse;
    const morgan = await signedInRequest('morgan');
    const preview = await morgan.json<PairPreviewResponse>(await morgan.get(`/api/auth/pair/preview?code=${body.code}`));
    expect(preview.approx_location).toBe('Toronto, CA');
  });
});

describe('another signed-in device (/signin/device)', () => {
  it('renders the same code and QR as /pair, sets the secret cookie, and is refused to a signed-in browser', async () => {
    const res = await workerFetch('/signin/device', { headers: { accept: 'text/html', 'cf-connecting-ip': freshIp(), 'user-agent': UA_LAPTOP } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const page = await res.text();
    expect(page).toMatch(/id="pair-code"[^>]*>\d{3}<span class="gap"> <\/span>\d{3}/);
    expect(page).toContain('<svg');
    expect(page).toContain('Phone or laptop');
    expect(page).not.toContain('<script>'); // CSP: no inline scripts
    expect(cookieOf(res, 'pair')).toBeTruthy();
    expect((await lobbyRows<{ started_from: string }>('SELECT started_from FROM pairings'))[0]!.started_from).toBe('signin');

    const morgan = await signedInRequest('morgan');
    const signedIn = await morgan.get('/signin/device', { headers: { accept: 'text/html' } });
    expect([signedIn.status, signedIn.headers.get('location')]).toEqual([302, '/']);
  });

  it('approve as the signed-in member: a 30-day phone session, named for the device', async () => {
    const f = await startDevice('signin', UA_LAPTOP);
    const morgan = await signedInRequest('morgan');
    const preview = await morgan.json<PairPreviewResponse>(await morgan.get(`/api/auth/pair/preview?code=${f.body.code}`));
    expect(preview).toMatchObject({ user_agent: 'Safari on Mac', default_kind: 'phone' });
    expect((await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'phone' })).status).toBe(200);
    expect(await f.poll()).toEqual({ status: 'approved' });

    const claim = await f.claim();
    expect(claim.status).toBe(200);
    const set = claim.headers.get('set-cookie')!;
    expect(set).toContain('Max-Age=2592000'); // 30 days
    const sessionCookie = cookieOf(claim, 'session')!;
    const me = (await (await workerFetch('/api/auth/me', { headers: { cookie: sessionCookie } })).json()) as MeResponse;
    expect(me).toMatchObject({ kind: 'phone', member_id: 'morgan', device_name: "Morgan's Mac" });
    expect((await workerFetch('/api/household', { headers: { cookie: sessionCookie } })).status).toBe(200);
    expect((await f.claim()).status).toBe(400); // one claim only
    expect((await morgan.get('/api/auth/me')).status).toBe(200); // the approver's own session is untouched
  });

  it('approver can choose a shared frame instead, which needs a name and lasts a year', async () => {
    const f = await startDevice('signin', UA_LAPTOP);
    const morgan = await signedInRequest('morgan');
    expect((await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame' })).status).toBe(400); // no name
    expect((await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'frame', device_name: 'Hall' })).status).toBe(200);
    await f.poll();
    const claim = await f.claim();
    expect(claim.headers.get('set-cookie')).toContain('Max-Age=31536000');
    expect(await (await workerFetch('/api/auth/me', { headers: { cookie: cookieOf(claim, 'session')! } })).json()).toMatchObject({ kind: 'frame', member_id: null, device_name: 'Hall' });
  });

  it('a pairing from /pair can be approved as a phone too (the approver picks)', async () => {
    const f = await startDevice('pair');
    const morgan = await signedInRequest('morgan');
    expect((await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'phone' })).status).toBe(200);
    await f.poll();
    const claim = await f.claim();
    expect(claim.headers.get('set-cookie')).toContain('Max-Age=2592000');
    expect(await (await workerFetch('/api/auth/me', { headers: { cookie: cookieOf(claim, 'session')! } })).json()).toMatchObject({ kind: 'phone', member_id: 'morgan' });
  });

  it('claim without the secret cookie fails for a phone too', async () => {
    const f = await startDevice('signin', UA_LAPTOP);
    const morgan = await signedInRequest('morgan');
    await morgan.post('/api/auth/pair/approve', { code: f.body.code, kind: 'phone' });
    const nocookie = await workerFetch('/api/auth/pair/claim', { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': freshIp() } });
    expect(nocookie.status).toBe(400);
    expect(nocookie.headers.get('set-cookie') ?? '').not.toContain('session=');
    expect((await f.claim()).status).toBe(200);
  });

  it('reloading the page shows the same code; the other page starts its own pairing', async () => {
    const f = await startDevice('signin', UA_LAPTOP);
    const again = await workerFetch('/api/auth/pair/start', { method: 'POST', body: JSON.stringify({ from: 'signin' }), headers: { cookie: f.cookie, 'cf-connecting-ip': freshIp() } });
    expect(((await again.json()) as PairStartResponse).code).toBe(f.body.code);
    const other = await workerFetch('/api/auth/pair/start', { method: 'POST', body: JSON.stringify({ from: 'pair' }), headers: { cookie: f.cookie, 'cf-connecting-ip': freshIp() } });
    expect(((await other.json()) as PairStartResponse).code).not.toBe(f.body.code);
    expect((await lobbyRows<{ n: number }>('SELECT count(*) n FROM pairings'))[0]!.n).toBe(2);
  });
});
