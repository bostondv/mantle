import { describe, expect, it } from 'vitest';
import { burstLimit, hourlyCap, LOCAL_CAP_SCALE } from '../src/lib/ratelimit.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { env } from './helpers.ts';

describe('hourly caps (hourlyCap)', () => {
  it('production and staging keep the number the code asks for', () => {
    expect(hourlyCap({ ENV: 'production' }, 20)).toBe(20);
    expect(hourlyCap({ ENV: 'staging' }, 20)).toBe(20);
  });

  it('a local run gets LOCAL_CAP_SCALE times the number, so every e2e browser (all 127.0.0.1) can run the suite', () => {
    expect(LOCAL_CAP_SCALE).toBe(100);
    expect(hourlyCap({ ENV: 'local' }, 20)).toBe(2000);
  });
});

describe('burst limit without a binding (the lobby counter: 10 a minute per key)', () => {
  it('ten a minute for a key, then refused until the minute is up', async () => {
    const lobby = lobbyOf(env);
    const key = `burst-${crypto.randomUUID()}`;
    const now = Date.now();
    for (let i = 0; i < 10; i++) expect(await burstLimit({}, lobby, 'pair', key, now)).toBe(true);
    expect(await burstLimit({}, lobby, 'pair', key, now)).toBe(false);
    expect(await burstLimit({}, lobby, 'pair', key, now + 60_000)).toBe(true);
  });
});
