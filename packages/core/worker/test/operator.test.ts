import { beforeEach, describe, expect, it } from 'vitest';
import { EXAMPLE } from './household.ts';
import { anonRequest, env, frontFetch, requestFor, workerFetch } from './helpers.ts';
import { cookieOf, freshIp, resetAuthTables } from './auth-util.ts';

/** The test Worker's operator token (packages/core/worker/vitest.config.ts). */
const TOKEN = (env as unknown as { OPERATOR_TOKEN: string }).OPERATOR_TOKEN;

const operator = (path: string, body: unknown, authorization = `Bearer ${TOKEN}`) =>
  workerFetch(path, { method: 'POST', body: JSON.stringify(body), headers: { authorization, 'cf-connecting-ip': freshIp() } });

describe('operator routes: the token', () => {
  it('without OPERATOR_TOKEN the routes do not exist: 404, whatever is sent', async () => {
    const res = await frontFetch({ OPERATOR_TOKEN: undefined })(
      requestFor('/api/operator/signin-link', { method: 'POST', body: JSON.stringify({ member_id: 'morgan' }), headers: { authorization: `Bearer ${TOKEN}` } }),
    );
    expect(res.status).toBe(404);
  });

  it('a missing, wrong or bare token is 401', async () => {
    expect((await workerFetch('/api/operator/signin-link', { method: 'POST', body: JSON.stringify({ member_id: 'morgan' }) })).status).toBe(401);
    expect((await operator('/api/operator/signin-link', { member_id: 'morgan' }, 'Bearer not-the-token')).status).toBe(401);
    expect((await operator('/api/operator/signin-link', { member_id: 'morgan' }, TOKEN)).status).toBe(401);
  });
});

describe('operator: sign-in links', () => {
  beforeEach(resetAuthTables);

  it('makes a ten-minute link for an adult; the member signs in from it, once', async () => {
    const res = await operator('/api/operator/signin-link', { member_id: 'morgan' });
    expect(res.status).toBe(201);
    const { url, expires_at } = (await res.json()) as { url: string; expires_at: number };
    expect(url).toMatch(/^http:\/\/localhost\/signin\/link\?t=[0-9a-f]{64}$/);
    expect(expires_at - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(expires_at - Date.now()).toBeLessThanOrEqual(10 * 60_000);

    const t = new URL(url).searchParams.get('t')!;
    const page = await anonRequest(`/signin/link?t=${t}`, { headers: { accept: 'text/html' } });
    expect(await page.text()).toContain('Sign in as Morgan');
    const signed = await workerFetch('/signin/link', { method: 'POST', body: new URLSearchParams({ t }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(signed.status).toBe(303);
    expect(cookieOf(signed, 'session')).toMatch(/^session=home\./);
    const again = await workerFetch('/signin/link', { method: 'POST', body: new URLSearchParams({ t }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(again.status).toBe(400);
  });

  it('a kid, or nobody, gets no link: 404 unknown_member', async () => {
    for (const member_id of ['nora', 'nobody']) {
      const res = await operator('/api/operator/signin-link', { member_id });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'unknown_member' });
    }
  });

  it('a malformed member or household id is 400', async () => {
    expect((await operator('/api/operator/signin-link', { member_id: '' })).status).toBe(400);
    expect((await operator('/api/operator/signin-link', { household_id: 'Not A Household!', member_id: 'morgan' })).status).toBe(400);
  });
});

describe('operator: household setup (self-hosted)', () => {
  beforeEach(resetAuthTables);

  it('a household that is set up is refused with 409, unless overwrite is asked for', async () => {
    const refused = await operator('/api/operator/setup', { file: EXAMPLE });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'already_set_up' });
    const loaded = await operator('/api/operator/setup', { file: EXAMPLE, overwrite: true });
    expect(loaded.status).toBe(200);
    expect(await loaded.json()).toMatchObject({ ok: true });
  });

  it('a file that is not a household is 400, and a body over 4 MiB is 413', async () => {
    expect((await operator('/api/operator/setup', { file: { members: [] }, overwrite: true })).status).toBe(400);
    expect((await operator('/api/operator/setup', { file: 'x'.repeat(4 * 1024 * 1024 + 10) })).status).toBe(413);
  });
});
