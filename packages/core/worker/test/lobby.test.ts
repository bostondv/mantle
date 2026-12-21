import { beforeEach, describe, expect, it } from 'vitest';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { env } from './helpers.ts';
import { lobbyExec, lobbyRows, resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);

const DAY = 86_400_000;
const lobby = lobbyOf(env);

describe('lobby counters: a fixed window per key', () => {
  it('allows the limit inside a window, refuses past it, and opens a fresh window after it', async () => {
    const key = `window:${crypto.randomUUID()}`;
    const t0 = Date.now();
    expect(await lobby.hit(key, 2, 60_000, t0)).toBe(true);
    expect(await lobby.hit(key, 2, 60_000, t0 + 1_000)).toBe(true);
    expect(await lobby.hit(key, 2, 60_000, t0 + 2_000)).toBe(false);
    expect(await lobby.hit(key, 2, 60_000, t0 + 60_000)).toBe(true);
  });

  it('keys count apart', async () => {
    const t = Date.now();
    expect(await lobby.hit('apart:1', 1, 60_000, t)).toBe(true);
    expect(await lobby.hit('apart:1', 1, 60_000, t)).toBe(false);
    expect(await lobby.hit('apart:2', 1, 60_000, t)).toBe(true);
  });
});

describe('lobby purge: the hourly alarm keeps the lobby small', () => {
  it('drops what expired more than a day ago and what its window closed, and keeps what is live or only just expired', async () => {
    const now = Date.now();
    await lobby.linkCreate({ token_hash: 'stale-link', household_id: 'home', member_id: 'morgan', now: now - 3 * DAY, ttl_ms: 60_000 });
    await lobby.linkCreate({ token_hash: 'just-expired', household_id: 'home', member_id: 'morgan', now: now - 61_000, ttl_ms: 60_000 });
    await lobby.linkCreate({ token_hash: 'live-link', household_id: 'home', member_id: 'morgan', now, ttl_ms: 10 * 60_000 });
    await lobbyExec(
      "INSERT INTO pairings (id, code_hash, secret_hash, status, started_from, created_at, expires_at) VALUES ('stale-pair', 'c1', 's1', 'pending', 'pair', ?, ?)",
      now - 3 * DAY,
      now - 3 * DAY + 60_000,
    );
    await lobbyExec(
      "INSERT INTO pairings (id, code_hash, secret_hash, status, started_from, created_at, expires_at) VALUES ('live-pair', 'c2', 's2', 'pending', 'pair', ?, ?)",
      now,
      now + 600_000,
    );
    await lobby.hit('stale:key', 1, 60_000, now - 3 * DAY);
    await lobby.hit('live:key', 1, 60_000, now);

    await lobby.purge(now);

    const left = (
      await lobbyRows<{ k: string }>(
        'SELECT token_hash AS k FROM signin_links UNION ALL SELECT id AS k FROM pairings UNION ALL SELECT key AS k FROM counters ORDER BY k',
      )
    ).map((r) => r.k);
    expect(left).toEqual(['just-expired', 'live-link', 'live-pair', 'live:key']);
  });
});
