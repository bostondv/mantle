import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './schema.ts';

export { schema };

/**
 * The household's database as the routes use it. At runtime it is the household object's SQLite (household/db.ts), whose
 * builders run synchronously; `await` on those results is harmless. Typed as D1, the API the routes were written against:
 * db.batch runs its statements in one transaction, all or nothing.
 */
export type Db = DrizzleD1Database<typeof schema>;

/** drizzle over a D1-compatible database (the control plane, and the test harness's shim over a household's SQLite). */
export const getDb = (d1: D1Database) => drizzle(d1, { schema });
