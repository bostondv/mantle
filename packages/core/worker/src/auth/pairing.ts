// Pairing: a new device (a frame, or another phone or laptop) gets a six-digit code and QR; a signed-in phone approves it;
// the new device claims its session with the secret cookie it was given. The state is in the lobby (lobby/rpc.ts): the
// front starts and claims, the household object approves (it knows the approver and its household).
import type { PairingRow, LobbyRpc } from '../lobby/rpc.ts';
import type { SessionKind } from '@fd/shared';
import { pairCodeFor, pairCodeHash, pairSecretHash, newPairSecret } from './tokens.ts';
import { safeNext } from './next.ts';

export const PAIR_TTL = 10 * 60_000;
/** Codes are six digits: a clash with a live pending code is retried with a new secret, this many times at most. */
const MAX_CODE_TRIES = 8;

/** Which page started the pairing: /pair (a frame) or /signin/device (another phone or laptop). */
export type PairStart = 'pair' | 'signin';
/** The approver's choice: a phone or laptop signed in as the approver, or a shared frame with a name. */
export type PairChoice = { kind: 'phone' } | { kind: 'frame'; device_name: string };

export interface StartedPairing {
  pairing_id: string;
  /** The new device's secret: the caller sets it as the pairing cookie. */
  secret: string;
  code: string;
  expires_at: number;
}

export type StartPairingResult = { ok: true; pairing: StartedPairing } | { ok: false; reason: 'full' | 'too_many' };

/**
 * Starts a pairing, or resumes the browser's own live pending pairing from the same page (its code stays the same across a
 * reload). `existingSecret` is the browser's pairing cookie, if any.
 */
export async function startPairing(
  lobby: LobbyRpc,
  key: string,
  opts: { from: PairStart; next: string | null; userAgent: string | null; ipHint: string; existingSecret: string | null; now: number },
): Promise<StartPairingResult> {
  if (opts.existingSecret) {
    const own = await lobby.pairBySecret(await pairSecretHash(opts.existingSecret, key));
    if (own && own.status === 'pending' && own.started_from === opts.from && own.expires_at > opts.now) {
      return { ok: true, pairing: { pairing_id: own.id, secret: opts.existingSecret, code: await pairCodeFor(opts.existingSecret, key), expires_at: own.expires_at } };
    }
  }
  for (let i = 0; i < MAX_CODE_TRIES; i++) {
    const secret = newPairSecret();
    const code = await pairCodeFor(secret, key);
    const id = crypto.randomUUID();
    const result = await lobby.pairCreate({
      id,
      code_hash: await pairCodeHash(code, key),
      secret_hash: await pairSecretHash(secret, key),
      started_from: opts.from,
      next_path: opts.from === 'signin' ? safeNext(opts.next) : null,
      user_agent: opts.userAgent?.slice(0, 300) ?? null,
      ip_hint: opts.ipHint,
      created_at: opts.now,
      expires_at: opts.now + PAIR_TTL,
    });
    if (result === 'full') return { ok: false, reason: 'full' };
    if (result === 'ok') return { ok: true, pairing: { pairing_id: id, secret, code, expires_at: opts.now + PAIR_TTL } };
  }
  return { ok: false, reason: 'too_many' };
}

/** What the approver sees for a code: null when the code is unknown, expired or used. */
export async function previewPairing(lobby: LobbyRpc, key: string, code: string, now: number): Promise<PairingRow | null> {
  return lobby.pairByCode(await pairCodeHash(code, key), now);
}

/** The session kind a pending pairing asks for: a phone when it came from a phone's sign-in page, a frame otherwise. */
export const defaultKindOf = (row: PairingRow): SessionKind => (row.started_from === 'signin' ? 'phone' : 'frame');
