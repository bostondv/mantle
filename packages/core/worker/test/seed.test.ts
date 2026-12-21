/**
 * The local seed inside a household object (household/seed.ts): the fixture statements load into its tables and read back,
 * a failure leaves the rows as they were, only INSERT and DELETE on application tables get through, images land in the
 * household's own prefix, and nothing is written outside ENV=local. The statements are the ones scripts/seed.ts sends.
 */
import { describe, expect, it } from 'vitest';
import { runInDurableObject } from 'cloudflare:test';
import { env as bindings } from 'cloudflare:workers';
import calendar from '../../../../fixtures/calendar.json';
import chores from '../../../../fixtures/chores.json';
import lists from '../../../../fixtures/lists.json';
import meals from '../../../../fixtures/meals.json';
import pantry from '../../../../fixtures/pantry.json';
import photos from '../../../../fixtures/photos.json';
import recipes from '../../../../fixtures/recipes.json';
import example from '../../../../household.example.json';
import type { CalendarFixture, ChoresFixture, ListsFixture, MealsFixture, PantryFixture, PhotosFixture, RecipesFixture } from '../../../../fixtures/types.ts';
import { checkHouseholdFile, type HouseholdFile } from '../../../../scripts/household-sql.ts';
import { buildSeedStatements, type Fixtures, secondFamilyFixtures } from '../../../../scripts/seed-sql.ts';
import { loadHousehold } from '../src/household.ts';
import { openDb } from '../src/household/db.ts';
import { scopedEnv } from '../src/household/env.ts';
import { checkSeedStatements, holdsMoreThanOneStatement, seedHousehold, SeedRefused } from '../src/household/seed.ts';
import { scopedBucket } from '../src/household/photos.ts';
import type { Env } from '../src/env.ts';
import { objectOf } from './helpers.ts';

const FIXTURES: Fixtures = {
  household: example as HouseholdFile,
  calendar: calendar as CalendarFixture,
  lists: lists as ListsFixture,
  chores: chores as ChoresFixture,
  recipes: recipes as RecipesFixture,
  meals: meals as MealsFixture,
  pantry: pantry as PantryFixture,
  photos: photos as PhotosFixture,
};
const STATEMENTS = buildSeedStatements(FIXTURES);

/** Runs a check against one household object's storage, with its scoped environment (as the object builds it). */
const inObject = <T>(id: string, fn: (storage: DurableObjectStorage, env: Env) => Promise<T>) =>
  runInDurableObject(objectOf(id), (_, state) => fn(state.storage, scopedEnv(bindings, id, state.storage)));

const count = (storage: DurableObjectStorage, table: string) =>
  storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM "${table}"`).one().n;

describe('the fixture statements', () => {
  it('load into the object, and the household reads back with its members', async () => {
    await inObject('seed-load', async (storage, env) => {
      const result = await seedHousehold(storage, env, { statements: STATEMENTS, images: [] });
      expect(result).toEqual({ statements: STATEMENTS.length, images: 0 });

      const household = await loadHousehold(openDb(storage));
      expect(household).toMatchObject({ name: 'Home', timezone: 'America/Toronto' });
      expect(household!.members.map((m) => m.id)).toEqual(['morgan', 'jamie', 'nora', 'felix']);

      expect(count(storage, 'lists')).toBe(FIXTURES.lists.lists.length);
      const purchases = (FIXTURES.lists.purchases ?? []).reduce((n, p) => n + p.days_ago.length, 0);
      expect(count(storage, 'list_items')).toBe(FIXTURES.lists.items.length + purchases);
      expect(count(storage, 'recipes')).toBe(FIXTURES.recipes.recipes.length);
      expect(count(storage, 'photos')).toBe(FIXTURES.photos.photos.length);
      expect(count(storage, 'mock_calendar_events')).toBe(FIXTURES.calendar.events.length);
    });
  });

  it('replaces the fixture rows when loaded again: the counts do not grow', async () => {
    await inObject('seed-again', async (storage, env) => {
      await seedHousehold(storage, env, { statements: STATEMENTS, images: [] });
      const before = count(storage, 'list_items');
      await seedHousehold(storage, env, { statements: STATEMENTS, images: [] });
      expect(count(storage, 'list_items')).toBe(before);
    });
  });

  it('every statement the generator makes passes the object check, one statement each', () => {
    for (const statement of STATEMENTS) {
      expect(() => checkSeedStatements([statement])).not.toThrow();
      expect(holdsMoreThanOneStatement(statement)).toBe(false);
    }
  });

  it('the second family is a valid household with example.org emails, and loads on its own', async () => {
    const second = secondFamilyFixtures();
    expect(() => checkHouseholdFile(second.household)).not.toThrow();
    for (const m of second.household.members) if (m.email) expect(m.email.endsWith('@example.org')).toBe(true);

    await inObject('seed-second', async (storage, env) => {
      await seedHousehold(storage, env, { statements: buildSeedStatements(second), images: [] });
      expect((await loadHousehold(openDb(storage)))?.name).toBe('Riverside');
      expect(count(storage, 'lists')).toBe(1);
      expect(count(storage, 'list_items')).toBe(second.lists.items.length);
    });
  });
});

describe('a failing seed', () => {
  it('leaves every row as it was: the statements before the failure are rolled back', async () => {
    await inObject('seed-atomic', async (storage, env) => {
      await seedHousehold(storage, env, { statements: STATEMENTS, images: [] });
      const before = count(storage, 'lists');
      // the delete runs, then the insert fails (two values for one column): the transaction must undo the delete
      const broken = ['DELETE FROM "lists";', 'INSERT INTO "lists" ("id") VALUES (\'x\', \'y\');'];
      await expect(seedHousehold(storage, env, { statements: broken, images: [] })).rejects.toThrow();
      expect(count(storage, 'lists')).toBe(before);
    });
  });
});

describe('what a seed may write', () => {
  it.each([
    ['DROP TABLE "lists";', 'a schema change'],
    ['UPDATE "lists" SET title = \'x\';', 'an update'],
    ['SELECT * FROM "lists";', 'a read'],
    ['PRAGMA foreign_keys = OFF;', 'a pragma'],
    ['ATTACH DATABASE \'x\' AS other;', 'an attach'],
    ['INSERT INTO "_fd_kv" ("key", "value") VALUES (\'a\', \'b\');', 'the runtime key-value table'],
    ['DELETE FROM "_fd_migrations";', 'the migration record'],
    ['INSERT INTO sqlite_master VALUES (1);', 'the schema table'],
    ['INSERT INTO "lists" ("id") VALUES (\'a\'); DROP TABLE "lists";', 'a second statement after a valid insert'],
    ['DELETE FROM "lists"; DELETE FROM "members";', 'two deletes in one string'],
    ['INSERT INTO "lists" ("id", "title") VALUES (\'a\', \'unterminated);', 'an unterminated string'],
  ])('refuses %s (%s), writing nothing', async (statement) => {
    await inObject('seed-refuse', async (storage, env) => {
      await seedHousehold(storage, env, { statements: STATEMENTS, images: [] });
      const before = count(storage, 'lists');
      await expect(seedHousehold(storage, env, { statements: ['DELETE FROM "lists";', statement], images: [] })).rejects.toBeInstanceOf(SeedRefused);
      expect(count(storage, 'lists')).toBe(before);
    });
  });

  it('keeps a `;` inside a quoted value, which is data and not a second statement', async () => {
    await inObject('seed-semicolon', async (storage, env) => {
      const row = 'INSERT INTO "lists" ("id", "title", "kind", "sort", "position", "created_at") VALUES (\'semi\', \'Milk; eggs; bread\', \'shopping\', \'manual\', 0, 1);';
      await seedHousehold(storage, env, { statements: [row], images: [] });
      expect(storage.sql.exec<{ title: string }>("SELECT title FROM lists WHERE id = 'semi'").one().title).toBe('Milk; eggs; bread');
    });
  });

  it('refuses everything outside ENV=local, and writes nothing', async () => {
    await inObject('seed-production', async (storage, env) => {
      const production = { ...env, ENV: 'production' } as Env;
      await expect(seedHousehold(storage, production, { statements: STATEMENTS, images: [] })).rejects.toBeInstanceOf(SeedRefused);
      expect(count(storage, 'household_settings')).toBe(0);
    });
  });

  it('refuses input that is not the seed format', async () => {
    await inObject('seed-shape', async (storage, env) => {
      await expect(seedHousehold(storage, env, { statements: 'DELETE FROM "lists";', images: [] })).rejects.toBeInstanceOf(SeedRefused);
      await expect(seedHousehold(storage, env, { statements: [], images: [{ key: 'a.webp', bytes: 'not bytes' }] })).rejects.toBeInstanceOf(SeedRefused);
    });
  });
});

describe('images', () => {
  it('land under the household prefix, and no other household can read them', async () => {
    const id = 'seed-images';
    await inObject(id, async (storage, env) => {
      await seedHousehold(storage, env, {
        statements: ['DELETE FROM "albums";'],
        images: [{ key: 'display/seed-test.webp', bytes: new Uint8Array([1, 2, 3]), contentType: 'image/webp' }],
      });
    });
    const own = await scopedBucket(bindings.PHOTOS, id).get('display/seed-test.webp');
    expect(own?.key).toBe('display/seed-test.webp');
    expect(Array.from(new Uint8Array(await own!.arrayBuffer()))).toEqual([1, 2, 3]);
    expect(await bindings.PHOTOS.get(`h/${id}/display/seed-test.webp`)).not.toBeNull();
    expect(await scopedBucket(bindings.PHOTOS, 'seed-images-other').get('display/seed-test.webp')).toBeNull();
  });
});
