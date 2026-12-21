import { lt } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { sessions } from '../db/schema.ts';

/**
 * Nightly: drops expired sessions. Pairings, sign-in links, email codes, invitations and rate-limit counters live in the
 * lobby now, which purges its own rows hourly (lobby/do.ts).
 */
export async function purgeExpiredAuth(db: Db, now = Date.now()): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expires_at, now));
}
