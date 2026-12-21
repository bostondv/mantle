import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptToken, encryptToken } from '../src/google/crypto.ts';
import { GoogleTokenError } from '../src/google/oauth.ts';
import { connectionStatus, KEYS, readAccess, readAccount, saveAccount } from '../src/google/store.ts';
import { getAccessToken, GoogleNotConnected } from '../src/google/tokens.ts';
import { connectAccount, env, json, PRIMARY, resetGoogle, stubGoogle } from './google-fake.ts';

afterEach(() => vi.restoreAllMocks());

describe('refresh token sealing', () => {
  it('round trips and never stores the plain token', async () => {
    const sealed = await encryptToken('1//0g-refresh-secret', env.SESSION_KEY);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('refresh-secret');
    expect(await decryptToken(sealed, env.SESSION_KEY)).toBe('1//0g-refresh-secret');
  });

  it('uses a fresh IV for each seal', async () => {
    expect(await encryptToken('same', env.SESSION_KEY)).not.toBe(await encryptToken('same', env.SESSION_KEY));
  });

  it('will not open under another key', async () => {
    const sealed = await encryptToken('token', env.SESSION_KEY);
    await expect(decryptToken(sealed, 'a-different-session-key-0123456789')).rejects.toThrow();
  });

  it('detects a changed ciphertext', async () => {
    const [v, iv, ct] = (await encryptToken('token', env.SESSION_KEY)).split('.');
    const flipped = `${ct![0] === 'A' ? 'B' : 'A'}${ct!.slice(1)}`;
    await expect(decryptToken(`${v}.${iv}.${flipped}`, env.SESSION_KEY)).rejects.toThrow();
    await expect(decryptToken('not-sealed', env.SESSION_KEY)).rejects.toThrow('unrecognised');
  });
});

describe('access tokens', () => {
  beforeEach(resetGoogle);

  it('refreshes once, then serves the cached token', async () => {
    await connectAccount();
    const g = stubGoogle(() => undefined, { expiresIn: 3600 });
    const first = await getAccessToken(env, PRIMARY);
    const second = await getAccessToken(env, PRIMARY);

    expect(second).toBe(first);
    const tokenCalls = g.seen.filter((s) => s.url.pathname === '/token');
    expect(tokenCalls).toHaveLength(1);
    const form = new URLSearchParams(tokenCalls[0]!.text);
    expect(tokenCalls[0]!.url.href).toBe('https://oauth2.googleapis.com/token');
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('refresh-1');
    expect(form.get('client_id')).toBe(env.GOOGLE_CLIENT_ID ?? '');
    expect(tokenCalls[0]!.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect((await readAccess(env.CACHE, 'morgan'))?.token).toBe(first);
  });

  it('keeps only the sealed refresh token in KV', async () => {
    await connectAccount('morgan@example.com', 'refresh-xyz');
    const account = await readAccount(env.CACHE, PRIMARY);
    expect(account?.email).toBe('morgan@example.com');
    expect(JSON.stringify(account)).not.toContain('refresh-xyz');
    expect(await decryptToken(account!.refresh, env.SESSION_KEY)).toBe('refresh-xyz');
  });

  it('refreshes again when the token is within a minute of expiry', async () => {
    await connectAccount();
    const g = stubGoogle(() => undefined, { expiresIn: 30 });
    const first = await getAccessToken(env, PRIMARY);
    const second = await getAccessToken(env, PRIMARY);
    expect(second).not.toBe(first);
    expect(g.seen.filter((s) => s.url.pathname === '/token')).toHaveLength(2);
  });

  it('answers with GoogleNotConnected and calls nothing when no account is stored', async () => {
    const g = stubGoogle(() => undefined);
    await expect(getAccessToken(env, PRIMARY)).rejects.toBeInstanceOf(GoogleNotConnected);
    expect(g.seen).toHaveLength(0);
  });

  it('marks the account disconnected on invalid_grant', async () => {
    await connectAccount();
    stubGoogle(() => undefined, { token: () => json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400) });

    await expect(getAccessToken(env, PRIMARY)).rejects.toBeInstanceOf(GoogleNotConnected);
    expect(await readAccount(env.CACHE, PRIMARY)).toBeNull();
    expect(await env.CACHE.get(KEYS.notice('morgan'))).toBe('revoked');
    const status = await connectionStatus(env, PRIMARY);
    expect(status).toMatchObject({ connected: false, email: null, needs_reconnect: true });
  });

  it('keeps the account on other token failures', async () => {
    await connectAccount();
    stubGoogle(() => undefined, { token: () => json({ error: 'server_error' }, 500) });
    await expect(getAccessToken(env, PRIMARY)).rejects.toBeInstanceOf(GoogleTokenError);
    expect(await readAccount(env.CACHE, PRIMARY)).not.toBeNull();
  });

  it('disconnects when the stored token was sealed under another SESSION_KEY', async () => {
    await saveAccount(env.CACHE, 'morgan', {
      email: 'family@example.com',
      scopes: [],
      refresh: await encryptToken('refresh-old', 'a-rotated-session-key-0123456789ab'),
      connected_at: 1,
    });
    const g = stubGoogle(() => undefined);
    await expect(getAccessToken(env, PRIMARY)).rejects.toBeInstanceOf(GoogleNotConnected);
    expect(g.seen).toHaveLength(0);
    expect((await connectionStatus(env, PRIMARY)).needs_reconnect).toBe(true);
  });
});
