import type { Migration } from '../household/migrate.ts';

/**
 * The lobby's own schema, applied in order like a household's (household/migrate.ts). It holds what exists before a
 * household is known: pairings, sign-in links, email codes, invites, rate-limit counters and the local mail capture.
 * Only hashes are stored (token, code and secret HMACs; see auth/tokens.ts), never a raw code, secret or token.
 */
export const LOBBY_MIGRATIONS: readonly Migration[] = [
  {
    name: '0001_counters',
    statements: [
      'CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0)',
    ],
  },
  {
    name: '0002_sign_in',
    statements: [
      // a device asking to be paired: `pending` until a signed-in phone approves it, `approved` until it claims its session
      `CREATE TABLE IF NOT EXISTS pairings (
        id TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        secret_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        started_from TEXT NOT NULL,
        next_path TEXT,
        user_agent TEXT,
        ip_hint TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        household_id TEXT,
        kind TEXT,
        device_name TEXT,
        approved_by TEXT
      )`,
      'CREATE INDEX IF NOT EXISTS pairings_code ON pairings (code_hash, status)',
      // a member sign-in link (scripts/signin-link.ts, through the operator route): single use, 10 minutes
      `CREATE TABLE IF NOT EXISTS signin_links (
        token_hash TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      )`,
      // an email sign-in: one live row per browser (browser_hash) and per address; the code is bound to the browser that asked
      `CREATE TABLE IF NOT EXISTS email_codes (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        browser_hash TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        link_hash TEXT NOT NULL,
        next_path TEXT NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      )`,
      'CREATE INDEX IF NOT EXISTS email_codes_browser ON email_codes (browser_hash)',
      'CREATE INDEX IF NOT EXISTS email_codes_email ON email_codes (email)',
      'CREATE INDEX IF NOT EXISTS email_codes_link ON email_codes (link_hash)',
      // an invitation to a family: a member to claim (or a new adult to create), single use, 7 days
      `CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        household_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        new_member INTEGER NOT NULL,
        name TEXT,
        color TEXT,
        family_name TEXT NOT NULL,
        inviter_name TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        revoked_at INTEGER
      )`,
      'CREATE INDEX IF NOT EXISTS invites_household ON invites (household_id)',
      // the local mail capture (ENV=local only): the last messages, for GET /api/test/mail
      `CREATE TABLE IF NOT EXISTS mail (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        to_address TEXT NOT NULL,
        subject TEXT NOT NULL,
        text TEXT NOT NULL,
        html TEXT NOT NULL
      )`,
    ],
  },
  {
    name: '0003_tombstones',
    statements: [
      // a household that was deleted (household/do.ts destroy): refused from then on, also after its object is evicted. Never purged.
      'CREATE TABLE IF NOT EXISTS deleted_households (household_id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL)',
    ],
  },
  {
    name: '0004_oauth',
    statements: [
      // apps that registered themselves (Dynamic Client Registration); a client metadata document is fetched, not stored
      `CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      )`,
      // an authorization code: single use, two minutes
      `CREATE TABLE IF NOT EXISTS oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        client_name TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        scope TEXT NOT NULL,
        household_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        replayed_at INTEGER
      )`,
    ],
  },
  {
    name: '0005_mail_reply_to_headers',
    statements: [
      // `headers` is a JSON object
      'ALTER TABLE mail ADD COLUMN reply_to TEXT',
      'ALTER TABLE mail ADD COLUMN headers TEXT',
    ],
  },
];
