import { env } from './helpers.ts';
import fx from '../../../../fixtures/chores.json';
import { getDb, schema } from '../src/db/index.ts';

const db = () => getDb(env.DB);

/** Empties every chores/rewards table (tests share one D1 per file). */
export async function clearChores() {
  const d = db();
  await d.batch([
    d.delete(schema.choreProfiles), d.delete(schema.exceptions), d.delete(schema.completions), d.delete(schema.starLedger),
    d.delete(schema.rewardProfiles), d.delete(schema.rewards), d.delete(schema.chores),
  ]);
}

/** Inserts in chunks that stay under D1's 100 bound-variable limit. */
async function insertAll(table: never, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const per = Math.max(1, Math.floor(90 / Object.keys(rows[0]!).length));
  for (let i = 0; i < rows.length; i += per) await db().insert(table).values(rows.slice(i, i + per) as never);
}

/** Loads fixtures/chores.json the way scripts/seed.ts does (ISO instants become epoch ms). */
export async function seedFixtureChores() {
  await clearChores();
  const ms = (s: string) => Date.parse(s);
  const S = schema as unknown as Record<string, never>;
  await insertAll(S.chores!, (fx.chores as object[]).map((r) => ({ ...r, archived_at: null })));
  await insertAll(S.choreProfiles!, fx.chore_profiles);
  await insertAll(S.exceptions!, fx.exceptions);
  await insertAll(S.completions!, fx.completions.map((r) => ({ ...r, completed_at: ms(r.completed_at) })));
  await insertAll(S.starLedger!, fx.star_ledger.map((r) => ({ ...r, at: ms(r.at) })));
  await insertAll(S.rewards!, (fx.rewards as object[]).map((r) => ({ ...r, archived_at: null })));
  await insertAll(S.rewardProfiles!, fx.reward_profiles);
}
