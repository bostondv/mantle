// The lobby's RPC surface, as its callers see it. Rows hold hashes only: a token, code or secret never reaches the lobby.
import type { HostEnv } from '../env.ts';

/** A household and a member: where a verified sign-in or a link leads. */
export interface Placement {
  household_id: string;
  member_id: string;
}

export interface PairingRow {
  id: string;
  status: 'pending' | 'approved' | 'claimed';
  started_from: 'pair' | 'signin';
  next_path: string | null;
  user_agent: string | null;
  ip_hint: string | null;
  created_at: number;
  expires_at: number;
  household_id: string | null;
  kind: 'phone' | 'frame' | null;
  device_name: string | null;
  approved_by: string | null;
}

export interface NewPairing {
  id: string;
  code_hash: string;
  secret_hash: string;
  started_from: 'pair' | 'signin';
  next_path: string | null;
  user_agent: string | null;
  ip_hint: string | null;
  created_at: number;
  expires_at: number;
}

export type EmailStart = { status: 'sent' } | { status: 'wait'; resend_in_ms: number } | { status: 'limited' };
export type EmailVerify = { status: 'ok'; email: string; next_path: string } | { status: 'wrong' } | { status: 'expired' } | { status: 'too_many' };

export interface EmailPending {
  email: string;
  next_path: string;
  created_at: number;
  expires_at: number;
}

export interface InviteRow {
  id: string;
  household_id: string;
  member_id: string;
  new_member: boolean;
  name: string | null;
  color: string | null;
  family_name: string;
  inviter_name: string;
  created_at: number;
  expires_at: number;
}

export interface NewInvite extends Omit<InviteRow, 'new_member'> {
  token_hash: string;
  new_member: boolean;
  created_by: string;
}

export interface MailRow {
  id: number;
  at: number;
  to_address: string;
  subject: string;
  text: string;
  html: string;
}

/** Every method is one transaction in the lobby object, so a check and the write that depends on it cannot interleave. */
export interface LobbyRpc {
  pairCreate(row: NewPairing): Promise<'ok' | 'full' | 'clash'>;
  pairByCode(codeHash: string, now: number): Promise<PairingRow | null>;
  pairApprove(a: { codeHash: string; now: number; household_id: string; member_id: string; kind: 'phone' | 'frame'; device_name: string }): Promise<boolean>;
  pairBySecret(secretHash: string): Promise<PairingRow | null>;
  pairClaim(secretHash: string, now: number): Promise<PairingRow | null>;

  linkCreate(a: { token_hash: string; household_id: string; member_id: string; now: number; ttl_ms: number }): Promise<void>;
  linkPeek(tokenHash: string, now: number): Promise<Placement | null>;
  linkConsume(tokenHash: string, now: number): Promise<Placement | null>;

  emailStart(a: {
    email: string;
    browser_hash: string;
    code_hash: string;
    link_hash: string;
    next_path: string;
    now: number;
    ttl_ms: number;
    resend_ms: number;
    per_email: number;
    window_ms: number;
  }): Promise<EmailStart>;
  emailPending(browserHash: string, now: number): Promise<EmailPending | null>;
  emailVerify(a: { browser_hash: string; code_hash: string; now: number }): Promise<EmailVerify>;
  emailLinkPeek(linkHash: string, now: number): Promise<{ email: string; next_path: string } | null>;
  emailLinkConsume(linkHash: string, now: number): Promise<{ email: string; next_path: string } | null>;

  inviteCreate(row: NewInvite): Promise<void>;
  inviteFind(tokenHash: string, now: number): Promise<InviteRow | null>;
  inviteConsume(id: string, now: number): Promise<boolean>;
  inviteRestore(id: string): Promise<void>;
  inviteList(householdId: string, now: number): Promise<InviteRow[]>;
  inviteRevoke(householdId: string, id: string, now: number): Promise<boolean>;

  /** A household was deleted: its tombstone, kept for good, so the household stays deleted after its object is evicted. Idempotent. */
  tombstone(householdId: string, now: number): Promise<void>;
  /** Whether the household was deleted (see tombstone). */
  isTombstoned(householdId: string): Promise<boolean>;

  /** A fixed-window counter: true when this hit is within `limit` per `window_ms`. Counts the hit either way. */
  hit(key: string, limit: number, windowMs: number, now: number): Promise<boolean>;
  mailPut(msg: { to: string; subject: string; text: string; html: string }, now: number): Promise<void>;
  mailList(): Promise<MailRow[]>;
  purge(now: number): Promise<void>;
}

/** The one lobby object (`LOBBY.idFromName('lobby')`). */
export function lobbyOf(env: Pick<HostEnv, 'LOBBY'>): LobbyRpc {
  return env.LOBBY.get(env.LOBBY.idFromName('lobby')) as unknown as LobbyRpc;
}
