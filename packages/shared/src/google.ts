/** The last nightly backup, shown in Settings. */
export interface BackupRecord {
  /** epoch ms */
  at: number;
  ok: boolean;
  file?: string;
  bytes?: number;
  removed?: number;
  /** backup files kept in the Drive folder after this run (newest KEEP) */
  files?: number;
  /** short code only, never a response body */
  error?: string;
}

/** The chores sync for the chosen Tasks list (Settings). `error` is only set when it is for the list now chosen. */
export interface ChoresSyncStatus {
  /** epoch ms of the last pass, or null */
  last: number | null;
  /** the message that stopped syncing to the chosen list, or null */
  error: string | null;
}

/** One Google connection: an adult's, or the primary's (the household's). */
export interface GoogleConnection {
  connected: boolean;
  email: string | null;
  scopes: string[];
  connected_at: number | null;
  /** true after Google revoked the grant or the stored token could not be opened: connect again */
  needs_reconnect: boolean;
}

/**
 * GET /api/google/status. `available`: this server has a Google client configured, so a connection can be made (false: the
 * household runs on its built-in calendar alone). `me` is the caller's own connection (no connection for a frame).
 * `household` is the primary's connection, which runs the family calendar, the meals on it, the household chores list and
 * the Drive backup, with the backup record and the chores sync for the chosen list.
 */
export interface GoogleStatus {
  available: boolean;
  me: GoogleConnection;
  household: GoogleConnection & {
    primary: string;
    last_backup: BackupRecord | null;
    chores_sync: ChoresSyncStatus;
  };
}

/** GET /api/google/calendars: the caller's writable calendars (or ?member=<adult>'s, for the primary). */
export interface GoogleCalendarsResponse {
  calendars: { id: string; title: string; primary: boolean }[];
}

/** GET /api/google/tasklists: the caller's Tasks lists, for the grocery list setting. */
export interface GoogleTaskListsResponse {
  tasklists: { id: string; title: string }[];
}

/** POST /api/google/backup: a backup made now, from an adult's phone. The record itself is in GET /api/google/status. */
export interface BackupNowResponse {
  ok: true;
  file: string;
  bytes: number;
  /** backup files kept in the Drive folder */
  files: number;
  /** older backups deleted by this run */
  removed: number;
}
