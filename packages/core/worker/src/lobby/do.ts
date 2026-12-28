import { DurableObject } from 'cloudflare:workers';
import type { HostEnv } from '../env.ts';
import { migrate, MigrationError } from '../household/migrate.ts';
import { safeEqual } from '../lib/crypto.ts';
import type { MailMessage } from '../mail/mailer.ts';
import { LOBBY_MIGRATIONS } from './schema.ts';
import type {
  EmailPending, EmailStart, EmailVerify, InviteRow, LobbyRpc, MailRow, MobileAuthCode, NewInvite, NewPairing, OauthClient, OauthCode, OauthCodeTake, PairingRow, Placement,
} from './rpc.ts';

/** Pending pairings at once, across every IP: the per-IP limit is the front's; this is the ceiling for the whole lobby. */
export const PENDING_PAIRING_CAP = 500;
/** Wrong codes per email code before it is dead (a new code is needed). */
export const MAX_CODE_TRIES = 5;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Rows past their use are kept this long, then the hourly alarm removes them. */
const KEEP_AFTER_EXPIRY = DAY;
const MAIL_KEPT = 20;
/** Registered OAuth clients kept at once; past it the longest unused go. */
export const OAUTH_CLIENT_CAP = 5000;
/** A registration never used, and one not used again, are removed after these. */
const UNUSED_CLIENT_KEPT = 7 * DAY;
const IDLE_CLIENT_KEPT = 365 * DAY;

type Row = Record<string, unknown>;

/**
 * The lobby: state that exists before a household is known. One instance, named `lobby`. RPC only. Every method is
 * synchronous inside (no await between its reads and writes), so each runs as one transaction and a check cannot interleave
 * with the write that depends on it. Its schema is applied when the object starts; a failing migration throws.
 */
export class LobbyDO extends DurableObject<HostEnv> implements LobbyRpc {
  constructor(ctx: DurableObjectState, env: HostEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      try {
        migrate(ctx.storage, LOBBY_MIGRATIONS);
      } catch (err) {
        console.error(`[lobby] ${err instanceof MigrationError ? err.migration : 'startup'} failed: ${err instanceof Error ? err.name : 'unknown'}`);
        throw err;
      }
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + HOUR);
    });
  }

  /** Hourly: removes what is expired or used long ago. */
  override async alarm(): Promise<void> {
    try {
      this.purgeNow(Date.now());
    } catch (err) {
      console.error(`[lobby] purge failed: ${err instanceof Error ? err.name : 'unknown'}`);
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + HOUR);
    }
  }

  // ---- pairing -----------------------------------------------------------------------------------------

  async pairCreate(row: NewPairing): Promise<'ok' | 'full' | 'clash'> {
    const pending = this.one<{ n: number }>('SELECT count(*) AS n FROM pairings WHERE status = ? AND expires_at > ?', 'pending', row.created_at);
    if ((pending?.n ?? 0) >= PENDING_PAIRING_CAP) return 'full';
    const clash = this.rows('SELECT id FROM pairings WHERE code_hash = ? AND status = ? AND expires_at > ?', row.code_hash, 'pending', row.created_at);
    if (clash.length) return 'clash';
    this.sql(
      `INSERT INTO pairings (id, code_hash, secret_hash, status, started_from, next_path, user_agent, ip_hint, created_at, expires_at)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      row.id, row.code_hash, row.secret_hash, row.started_from, row.next_path, row.user_agent, row.ip_hint, row.created_at, row.expires_at,
    );
    return 'ok';
  }

  async pairByCode(codeHash: string, now: number): Promise<PairingRow | null> {
    return this.pairing(this.rows('SELECT * FROM pairings WHERE code_hash = ? AND status = ? AND expires_at > ? LIMIT 1', codeHash, 'pending', now));
  }

  async pairApprove(a: { codeHash: string; now: number; household_id: string; member_id: string; kind: 'phone' | 'frame'; device_name: string }): Promise<boolean> {
    const won = this.rows(
      `UPDATE pairings SET status = 'approved', household_id = ?, approved_by = ?, kind = ?, device_name = ?
       WHERE code_hash = ? AND status = 'pending' AND expires_at > ? RETURNING id`,
      a.household_id, a.member_id, a.kind, a.device_name, a.codeHash, a.now,
    );
    return won.length > 0;
  }

  async pairBySecret(secretHash: string): Promise<PairingRow | null> {
    return this.pairing(this.rows('SELECT * FROM pairings WHERE secret_hash = ?', secretHash));
  }

  /** The approved pairing, moved to `claimed` in the same step: one claim only. */
  async pairClaim(secretHash: string, now: number): Promise<PairingRow | null> {
    return this.pairing(
      this.rows(
        `UPDATE pairings SET status = 'claimed' WHERE secret_hash = ? AND status = 'approved' AND expires_at > ? AND kind IS NOT NULL RETURNING *`,
        secretHash, now,
      ),
    );
  }

  // ---- member sign-in links (operator) -------------------------------------------------------------------

  async linkCreate(a: { token_hash: string; household_id: string; member_id: string; now: number; ttl_ms: number }): Promise<void> {
    this.sql(
      'INSERT INTO signin_links (token_hash, household_id, member_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      a.token_hash, a.household_id, a.member_id, a.now, a.now + a.ttl_ms,
    );
  }

  /** Read only: GET pages use it, so a link previewer cannot use a link. */
  async linkPeek(tokenHash: string, now: number): Promise<Placement | null> {
    return this.placement(this.rows('SELECT household_id, member_id FROM signin_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?', tokenHash, now));
  }

  async linkConsume(tokenHash: string, now: number): Promise<Placement | null> {
    return this.placement(
      this.rows('UPDATE signin_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING household_id, member_id', now, tokenHash, now),
    );
  }

  // ---- email codes ---------------------------------------------------------------------------------------

  /**
   * A new code for an address: at most `per_email` per window, and no second code for the same address within `resend_ms`.
   * It replaces every live code of that address and of that browser, so an older code (or link) stops working.
   */
  async emailStart(a: Parameters<LobbyRpc['emailStart']>[0]): Promise<EmailStart> {
    if (!this.hitNow(`email:${a.email}`, a.per_email, a.window_ms, a.now)) return { status: 'limited' };
    const last = this.one<{ created_at: number }>('SELECT created_at FROM email_codes WHERE email = ? ORDER BY created_at DESC LIMIT 1', a.email);
    if (last && a.now - last.created_at < a.resend_ms) return { status: 'wait', resend_in_ms: last.created_at + a.resend_ms - a.now };
    this.sql('DELETE FROM email_codes WHERE email = ? OR browser_hash = ?', a.email, a.browser_hash);
    this.sql(
      `INSERT INTO email_codes (id, email, browser_hash, code_hash, link_hash, next_path, tries, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      crypto.randomUUID(), a.email, a.browser_hash, a.code_hash, a.link_hash, a.next_path, a.now, a.now + a.ttl_ms,
    );
    return { status: 'sent' };
  }

  /** The live code of this browser (for the code page): its address and timing. Never the code. */
  async emailPending(browserHash: string, now: number): Promise<EmailPending | null> {
    const row = this.one<{ email: string; next_path: string; created_at: number; expires_at: number }>(
      'SELECT email, next_path, created_at, expires_at FROM email_codes WHERE browser_hash = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
      browserHash, now,
    );
    return row ? { email: row.email, next_path: row.next_path, created_at: row.created_at, expires_at: row.expires_at } : null;
  }

  /**
   * Checks a typed code against this browser's live code. The code hash is bound to the browser (auth/tokens.ts), so
   * another browser's code never matches. A wrong code counts; after MAX_CODE_TRIES wrong codes even the right one is refused.
   */
  async emailVerify(a: { browser_hash: string; code_hash: string; now: number }): Promise<EmailVerify> {
    const row = this.one<{ id: string; email: string; next_path: string; code_hash: string; tries: number }>(
      `SELECT id, email, next_path, code_hash, tries FROM email_codes WHERE browser_hash = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
      a.browser_hash, a.now,
    );
    if (!row) return { status: 'expired' };
    if (row.tries >= MAX_CODE_TRIES) return { status: 'too_many' };
    if (safeEqual(row.code_hash, a.code_hash)) {
      const won = this.rows('UPDATE email_codes SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id', a.now, row.id);
      if (won.length === 0) return { status: 'expired' };
      return { status: 'ok', email: row.email, next_path: row.next_path };
    }
    this.sql('UPDATE email_codes SET tries = tries + 1 WHERE id = ?', row.id);
    return { status: 'wrong' };
  }

  /** The one-tap link in the email: read only (GET shows a confirm button). */
  async emailLinkPeek(linkHash: string, now: number): Promise<{ email: string; next_path: string } | null> {
    const row = this.one<{ email: string; next_path: string }>(
      'SELECT email, next_path FROM email_codes WHERE link_hash = ? AND used_at IS NULL AND expires_at > ?',
      linkHash, now,
    );
    return row ?? null;
  }

  async emailLinkConsume(linkHash: string, now: number): Promise<{ email: string; next_path: string } | null> {
    const row = this.one<{ email: string; next_path: string }>(
      'UPDATE email_codes SET used_at = ? WHERE link_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email, next_path',
      now, linkHash, now,
    );
    return row ?? null;
  }

  // ---- invites ------------------------------------------------------------------------------------------

  async inviteCreate(row: NewInvite): Promise<void> {
    this.sql(
      `INSERT INTO invites (id, token_hash, household_id, member_id, new_member, name, color, family_name, inviter_name, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id, row.token_hash, row.household_id, row.member_id, row.new_member ? 1 : 0, row.name, row.color,
      row.family_name, row.inviter_name, row.created_by, row.created_at, row.expires_at,
    );
  }

  /** A live invite (unused, not revoked, not expired) by its token's hash. */
  async inviteFind(tokenHash: string, now: number): Promise<InviteRow | null> {
    const row = this.one<Row>('SELECT * FROM invites WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?', tokenHash, now);
    return row ? invite(row) : null;
  }

  /** Marks an invite used, once. False when it was used, revoked or expired meanwhile. */
  async inviteConsume(id: string, now: number): Promise<boolean> {
    return this.rows('UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? RETURNING id', now, id, now).length > 0;
  }

  /** Puts back an invite whose acceptance could not finish (the directory refused, say). */
  async inviteRestore(id: string): Promise<void> {
    this.sql('UPDATE invites SET used_at = NULL WHERE id = ?', id);
  }

  async inviteList(householdId: string, now: number): Promise<InviteRow[]> {
    return this.rows('SELECT * FROM invites WHERE household_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at', householdId, now).map(invite);
  }

  async inviteRevoke(householdId: string, id: string, now: number): Promise<boolean> {
    return this.rows(
      'UPDATE invites SET revoked_at = ? WHERE id = ? AND household_id = ? AND used_at IS NULL AND revoked_at IS NULL RETURNING id',
      now, id, householdId,
    ).length > 0;
  }

  // ---- OAuth clients and codes --------------------------------------------------------------------------

  async oauthClientCreate(client: OauthClient, now: number): Promise<void> {
    this.sql(
      'DELETE FROM oauth_clients WHERE client_id IN (SELECT client_id FROM oauth_clients ORDER BY coalesce(last_used_at, created_at) DESC LIMIT -1 OFFSET ?)',
      OAUTH_CLIENT_CAP - 1,
    );
    this.sql('INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)', client.client_id, client.name, JSON.stringify(client.redirect_uris), now);
  }

  async oauthClient(clientId: string, now: number): Promise<OauthClient | null> {
    const row = this.one<{ name: string; redirect_uris: string }>('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ? RETURNING name, redirect_uris', now, clientId);
    return row ? { client_id: clientId, name: row.name, redirect_uris: JSON.parse(row.redirect_uris) as string[] } : null;
  }

  async oauthCodeCreate(codeHash: string, code: OauthCode, expiresAt: number): Promise<void> {
    this.sql(
      `INSERT INTO oauth_codes (code_hash, client_id, client_name, redirect_uri, code_challenge, scope, household_id, member_id, grant_id, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      codeHash, code.client_id, code.client_name, code.redirect_uri, code.code_challenge, code.scope, code.household_id, code.member_id, code.grant_id, expiresAt,
    );
  }

  async oauthCodeTake(codeHash: string, now: number): Promise<OauthCodeTake> {
    const row = this.one<Row>('SELECT * FROM oauth_codes WHERE code_hash = ?', codeHash);
    if (!row) return { status: 'invalid' };
    if (row.used_at !== null) {
      this.sql('UPDATE oauth_codes SET replayed_at = ? WHERE code_hash = ?', now, codeHash);
      return { status: 'replayed', household_id: String(row.household_id), grant_id: String(row.grant_id) };
    }
    if (Number(row.expires_at) <= now) return { status: 'invalid' };
    this.sql('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ?', now, codeHash);
    return {
      status: 'ok',
      code: {
        client_id: String(row.client_id),
        client_name: String(row.client_name),
        redirect_uri: String(row.redirect_uri),
        code_challenge: String(row.code_challenge),
        scope: row.scope as OauthCode['scope'],
        household_id: String(row.household_id),
        member_id: String(row.member_id),
        grant_id: String(row.grant_id),
      },
    };
  }

  async oauthCodeReplayed(codeHash: string): Promise<boolean> {
    return this.one('SELECT code_hash FROM oauth_codes WHERE code_hash = ? AND replayed_at IS NOT NULL', codeHash) !== null;
  }

  // ---- mobile sign-in exchange codes --------------------------------------------------------------------

  async mobileCodeCreate(codeHash: string, entry: MobileAuthCode): Promise<void> {
    this.ctx.storage.kv.put(`mobile_code:${codeHash}`, entry);
  }

  async mobileCodeConsume(codeHash: string, now: number): Promise<MobileAuthCode | null> {
    const key = `mobile_code:${codeHash}`;
    const entry = this.ctx.storage.kv.get<MobileAuthCode>(key);
    if (!entry) return null;
    this.ctx.storage.kv.delete(key);
    if (entry.expires_at <= now) return null;
    return entry;
  }

  // ---- counters, mail, purge ------------------------------------------------------------------------------

  async tombstone(householdId: string, now: number): Promise<void> {
    this.sql('INSERT INTO deleted_households (household_id, deleted_at) VALUES (?, ?) ON CONFLICT(household_id) DO NOTHING', householdId, now);
  }

  async isTombstoned(householdId: string): Promise<boolean> {
    return this.one('SELECT household_id FROM deleted_households WHERE household_id = ?', householdId) !== null;
  }

  async hit(key: string, limit: number, windowMs: number, now: number): Promise<boolean> {
    return this.hitNow(key, limit, windowMs, now);
  }

  /** The local mail capture: the last MAIL_KEPT messages. Nothing is logged; the bodies hold codes and links. */
  async mailPut(msg: MailMessage, now: number): Promise<void> {
    this.sql(
      'INSERT INTO mail (at, to_address, subject, text, html, reply_to, headers) VALUES (?, ?, ?, ?, ?, ?, ?)',
      now, msg.to, msg.subject, msg.text, msg.html, msg.replyTo ?? null, msg.headers ? JSON.stringify(msg.headers) : null,
    );
    this.sql('DELETE FROM mail WHERE id NOT IN (SELECT id FROM mail ORDER BY id DESC LIMIT ?)', MAIL_KEPT);
  }

  async mailList(): Promise<MailRow[]> {
    return this.rows('SELECT id, at, to_address, subject, text, html, reply_to, headers FROM mail ORDER BY id DESC LIMIT ?', MAIL_KEPT).map((r) => ({
      id: Number(r.id), at: Number(r.at), to_address: String(r.to_address), subject: String(r.subject), text: String(r.text), html: String(r.html),
      reply_to: r.reply_to === null ? null : String(r.reply_to),
      headers: r.headers === null ? null : (JSON.parse(String(r.headers)) as Record<string, string>),
    }));
  }

  async purge(now: number): Promise<void> {
    this.purgeNow(now);
  }

  // ---- helpers ---------------------------------------------------------------------------------------------

  private purgeNow(now: number): void {
    const past = now - KEEP_AFTER_EXPIRY;
    this.sql('DELETE FROM pairings WHERE expires_at < ?', past);
    this.sql('DELETE FROM signin_links WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)', past, past);
    this.sql('DELETE FROM email_codes WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)', past, past);
    this.sql('DELETE FROM invites WHERE expires_at < ?', past);
    this.sql('DELETE FROM counters WHERE window_start < ?', past);
    this.sql('DELETE FROM oauth_codes WHERE expires_at < ?', past);
    this.sql('DELETE FROM oauth_clients WHERE last_used_at IS NULL AND created_at < ?', now - UNUSED_CLIENT_KEPT);
    this.sql('DELETE FROM oauth_clients WHERE last_used_at < ?', now - IDLE_CLIENT_KEPT);
    for (const [key, entry] of this.ctx.storage.kv.list<MobileAuthCode>({ prefix: 'mobile_code:' })) {
      if (!entry || entry.expires_at < now) this.ctx.storage.kv.delete(key);
    }
  }

  private hitNow(key: string, limit: number, windowMs: number, now: number): boolean {
    const row = this.one<{ window_start: number; count: number }>('SELECT window_start, count FROM counters WHERE key = ?', key);
    if (!row || now - row.window_start >= windowMs) {
      this.sql('INSERT INTO counters (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = 1', key, now);
      return true;
    }
    if (row.count >= limit) return false;
    this.sql('UPDATE counters SET count = count + 1 WHERE key = ?', key);
    return true;
  }

  private sql(query: string, ...binds: unknown[]): void {
    this.ctx.storage.sql.exec(query, ...binds).toArray();
  }

  private rows(query: string, ...binds: unknown[]): Row[] {
    return this.ctx.storage.sql.exec(query, ...binds).toArray() as Row[];
  }

  private one<T extends Row>(query: string, ...binds: unknown[]): T | null {
    return (this.ctx.storage.sql.exec(query, ...binds).toArray()[0] as T | undefined) ?? null;
  }

  private pairing(rows: Row[]): PairingRow | null {
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      status: r.status as PairingRow['status'],
      started_from: r.started_from as PairingRow['started_from'],
      next_path: (r.next_path as string | null) ?? null,
      user_agent: (r.user_agent as string | null) ?? null,
      ip_hint: (r.ip_hint as string | null) ?? null,
      created_at: Number(r.created_at),
      expires_at: Number(r.expires_at),
      household_id: (r.household_id as string | null) ?? null,
      kind: (r.kind as PairingRow['kind']) ?? null,
      device_name: (r.device_name as string | null) ?? null,
      approved_by: (r.approved_by as string | null) ?? null,
    };
  }

  private placement(rows: Row[]): Placement | null {
    const r = rows[0];
    return r ? { household_id: String(r.household_id), member_id: String(r.member_id) } : null;
  }
}

function invite(r: Row): InviteRow {
  return {
    id: String(r.id),
    household_id: String(r.household_id),
    member_id: String(r.member_id),
    new_member: Number(r.new_member) === 1,
    name: (r.name as string | null) ?? null,
    color: (r.color as string | null) ?? null,
    family_name: String(r.family_name),
    inviter_name: String(r.inviter_name),
    created_at: Number(r.created_at),
    expires_at: Number(r.expires_at),
  };
}
