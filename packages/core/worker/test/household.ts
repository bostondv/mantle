/**
 * The home household's rows. Every test file starts with the example household (household.example.json, fake emails) loaded
 * by setup.ts; tests that need another state use these helpers and must leave the example loaded.
 */
import type { HouseholdConfig } from '@fd/shared';
import example from '../../../../household.example.json';
import { householdSql, primaryOf, type HouseholdFile } from '../../../../scripts/household-sql.ts';
import { scopedCredential } from '../src/household/id.ts';
import { env, householdRpc } from './helpers.ts';

export const EXAMPLE = example as HouseholdFile;

/** The example household as the Worker reads it from D1 (HouseholdConfig). */
export const EXAMPLE_CONFIG: HouseholdConfig = {
  name: EXAMPLE.name,
  timezone: EXAMPLE.timezone,
  primaryMember: primaryOf(EXAMPLE),
  location: EXAMPLE.location!,
  groceryList: EXAMPLE.groceryList ?? '',
  ...(EXAMPLE.calendar ? { calendar: EXAMPLE.calendar } : {}),
  members: EXAMPLE.members,
};

const AT = Date.parse('2026-10-01T09:00:00-04:00');

/** Replaces the household rows with the example file (one transaction). */
export async function loadExampleHousehold(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM members'),
    env.DB.prepare('DELETE FROM household_settings'),
    ...householdSql(EXAMPLE, { at: AT, by: 'seed', log: false }).map((s) => env.DB.prepare(s)),
  ]);
}

/** No household at all: the Worker is "not set up". */
export async function clearHousehold(): Promise<void> {
  await env.DB.batch([env.DB.prepare('DELETE FROM members'), env.DB.prepare('DELETE FROM household_settings')]);
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * A household id nothing else in the file uses. A deleted object stays deleted for the rest of its file (its object is kept in
 * memory), so a test that deletes a household takes a new one.
 */
export const freshId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => ALPHABET[b % 32]).join('');

/** A household set up from the example, with Morgan (its primary) signed in: its id, and the cookie her browser holds. */
export async function householdWithPrimary(): Promise<{ id: string; cookie: string }> {
  const id = freshId();
  const created = await householdRpc(id).create(EXAMPLE_CONFIG);
  if (!created.ok) throw new Error(`set-up refused: ${JSON.stringify(created)}`);
  const token = await householdRpc(id).createSession({ kind: 'phone', member_id: 'morgan', device_name: null, user_agent: null });
  if (token === null) throw new Error('the primary could not sign in');
  return { id, cookie: `session=${await scopedCredential(id, token, env.SESSION_KEY)}` };
}
