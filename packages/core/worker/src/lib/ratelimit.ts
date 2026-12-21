import type { Env } from '../env.ts';
import type { LobbyRpc } from '../lobby/rpc.ts';

/**
 * Bursts (10 a minute per key): the Workers rate-limit binding when one is set (LOGIN_LIMIT, PAIR_LIMIT), else a counter in
 * the lobby, which is where the sign-in state lives. Returns true when the request is allowed. Longer windows call the
 * lobby's `hit` directly (email codes, the import inbox).
 */
export async function burstLimit(env: Pick<Env, 'LOGIN_LIMIT' | 'PAIR_LIMIT'>, lobby: Pick<LobbyRpc, 'hit'>, kind: 'login' | 'pair', key: string, now = Date.now()): Promise<boolean> {
  const binding = kind === 'login' ? env.LOGIN_LIMIT : env.PAIR_LIMIT;
  if (binding) return (await binding.limit({ key })).success;
  return lobby.hit(`${kind}:burst:${key}`, 10, 60_000, now);
}

/** Local runs (the dev server, the e2e suite) all come from 127.0.0.1, so every hourly cap is this many times larger there. */
export const LOCAL_CAP_SCALE = 100;

/** An hourly cap: `perHour` as production and staging have it, and LOCAL_CAP_SCALE times that in ENV=local (the numbers stay with their code). */
export function hourlyCap(env: { ENV: string }, perHour: number): number {
  return env.ENV === 'local' ? perHour * LOCAL_CAP_SCALE : perHour;
}
