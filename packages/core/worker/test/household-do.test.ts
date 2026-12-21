/**
 * The household object (household/do.ts) on its own: its migrations, its RPC (status, create, destroy, runJob), its batch
 * transactions and its alarm. Where a test needs other migrations or settings, the real class is built over the object's own
 * state (`runInDurableObject`), so the storage, the alarm and the constructor are the real ones.
 */
import { describe, expect, it, vi } from 'vitest';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env as bindings } from 'cloudflare:workers';
import { MIGRATIONS } from '../migrations/index.ts';
import { schema } from '../src/db/index.ts';
import { calendarSubscriptions } from '../src/db/schema.ts';
import { encryptToken } from '../src/google/crypto.ts';
import { loadHousehold } from '../src/household.ts';
import { openDb } from '../src/household/db.ts';
import { makeHouseholdDO } from '../src/household/do.ts';
import { SELF_ENTITLEMENTS } from '../src/entitlements/plan.ts';
import { migrate, MigrationError, type Migration } from '../src/household/migrate.ts';
import { scopedBucket } from '../src/household/photos.ts';
import { FIVE_MINUTES, nextNightlySlot } from '../src/household/schedule.ts';
import { connectAccount, json, resetGoogle, stubGoogle } from './google-fake.ts';
import { HOME, householdRpc, objectOf, PRODUCTION } from './helpers.ts';

const SETUP = {
  name: 'The Lakes',
  timezone: 'America/Toronto',
  location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
  members: [{ name: 'Ada', email: 'ada@example.com' }, { name: 'Ben', email: 'ben@example.com' }, { name: 'Cy', kid: true }],
};

/** A migration that cannot apply: its table does not exist. */
const BROKEN: Migration = { name: '0019_broken', statements: ['ALTER TABLE no_such_table ADD COLUMN x TEXT'] };
/** The same migration once the code is fixed: the retry applies it. */
const FIXED: Migration = { name: '0019_broken', statements: ['CREATE TABLE fixed_later (id TEXT PRIMARY KEY)'] };

const applied = (storage: DurableObjectStorage) =>
  storage.sql.exec<{ name: string }>('SELECT name FROM _fd_migrations ORDER BY name').toArray().map((r) => r.name);

const lastNightly = (storage: DurableObjectStorage) =>
  Number(storage.sql.exec<{ value: string }>("SELECT value FROM _fd_meta WHERE key = 'last_nightly'").one().value);

describe('migrations', () => {
  it('applies every migration to a new object, in order, and none on the next start', async () => {
    // the object's constructor migrates it, so each test empties its storage first: a fresh object is the empty one
    await runInDurableObject(objectOf('mig-fresh'), async (_, state) => {
      await state.storage.deleteAll();
      expect(migrate(state.storage, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.name));
      expect(migrate(state.storage, MIGRATIONS)).toEqual([]);
      expect(applied(state.storage)).toEqual(MIGRATIONS.map((m) => m.name));
    });
  });

  it('brings an object at an older schema up to date, and the last change lands on the rows it already has', async () => {
    await runInDurableObject(objectOf('mig-older'), async (_, state) => {
      await state.storage.deleteAll();
      // up to the migration before 0018: household_settings still has the primary_member default
      const cut = MIGRATIONS.findIndex((m) => m.name.startsWith('0018_'));
      migrate(state.storage, MIGRATIONS.slice(0, cut));
      const defaultOf = () =>
        state.storage.sql.exec<{ dflt_value: string | null }>("SELECT dflt_value FROM pragma_table_info('household_settings') WHERE name = 'primary_member'").one().dflt_value;
      expect(defaultOf()).not.toBeNull();
      state.storage.sql.exec("INSERT INTO members (id, name, color, kid, stars, position) VALUES ('ada', 'Ada', '#3D74F2', 0, 1, 0)");

      // every migration from 0018 on is still to run (0018 drops the default; later ones add tables)
      expect(migrate(state.storage, MIGRATIONS)).toEqual(MIGRATIONS.slice(cut).map((m) => m.name));
      expect(defaultOf()).toBeNull();
      expect(state.storage.sql.exec("SELECT name FROM members WHERE id = 'ada'").one()).toEqual({ name: 'Ada' });
    });
  });

  it('a failing migration applies none of its own, stops the run, and the next start retries it', async () => {
    await runInDurableObject(objectOf('mig-failed'), async (_, state) => {
      await state.storage.deleteAll();
      let failure: unknown;
      try {
        migrate(state.storage, [...MIGRATIONS, BROKEN]);
      } catch (err) {
        failure = err;
      }
      expect(failure).toBeInstanceOf(MigrationError);
      expect((failure as MigrationError).migration).toBe('0019_broken');
      expect(applied(state.storage)).toEqual(MIGRATIONS.map((m) => m.name));

      expect(migrate(state.storage, [...MIGRATIONS, FIXED])).toEqual(['0019_broken']);
      expect(state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'fixed_later'").toArray()).toHaveLength(1);
    });
  });

  it('answers 503 while its migrations are failing, and the next start retries them', async () => {
    await runInDurableObject(objectOf('mig-503'), async (_, state) => {
      await state.storage.deleteAll();
      const Failing = makeHouseholdDO({ migrations: [...MIGRATIONS, BROKEN], defaultEntitlements: SELF_ENTITLEMENTS });
      const failing = new Failing(state, bindings as never);
      await state.blockConcurrencyWhile(async () => {}); // the constructor's migrations run inside blockConcurrencyWhile: let them finish
      const res = await failing.fetch!(new Request('http://localhost/api/household', { headers: { 'x-fd-household': 'mig-503' } }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'household_unavailable' });
      expect(await failing.status()).toEqual({ householdId: 'mig-503', setUp: false, available: false });

      const Fixed = makeHouseholdDO({ migrations: [...MIGRATIONS, FIXED], defaultEntitlements: SELF_ENTITLEMENTS });
      const healthy = new Fixed(state, bindings as never);
      await state.blockConcurrencyWhile(async () => {});
      expect(await healthy.status()).toEqual({ householdId: 'mig-503', setUp: false, available: true });
    });
  });
});

describe('set-up and teardown', () => {
  it('is not set up until create, which sets it up once', async () => {
    expect(await householdRpc('setup-1').status()).toEqual({ householdId: 'setup-1', setUp: false, available: true });
    const created = await householdRpc('setup-1').create(SETUP);
    if (!created.ok) throw new Error(`create refused: ${JSON.stringify(created)}`);
    expect(created.memberIds).toHaveLength(3);
    expect(created.groceryListId).toEqual(expect.any(String));
    expect(await householdRpc('setup-1').status()).toEqual({ householdId: 'setup-1', setUp: true, available: true });
    expect(await householdRpc('setup-1').create(SETUP)).toEqual({ ok: false, error: 'already_set_up' });
  });

  it('refuses an invalid set-up and writes nothing', async () => {
    const adultless = { ...SETUP, members: [{ name: 'Cy', kid: true }] };
    expect(await householdRpc('setup-2').create(adultless)).toMatchObject({ ok: false, error: 'invalid' });
    expect(await householdRpc('setup-2').status()).toEqual({ householdId: 'setup-2', setUp: false, available: true });
  });

  it('destroy removes the household’s photos and storage, leaves another household’s photos, and then refuses every request', async () => {
    await householdRpc('gone-1').create(SETUP);
    await householdRpc('gone-2').create({ ...SETUP, name: 'Next door' });
    await scopedBucket(bindings.PHOTOS, 'gone-1').put('album/a.jpg', 'pixels');
    await scopedBucket(bindings.PHOTOS, 'gone-2').put('album/b.jpg', 'pixels');

    expect(await householdRpc('gone-1').destroy()).toEqual({ photosDeleted: 1 });
    expect(await bindings.PHOTOS.get('h/gone-1/album/a.jpg')).toBeNull();
    expect(await bindings.PHOTOS.get('h/gone-2/album/b.jpg')).not.toBeNull();
    expect(await householdRpc('gone-1').status()).toEqual({ householdId: 'gone-1', setUp: false, available: false });

    const res = await objectOf('gone-1').fetch(new Request('http://localhost/api/household', { headers: { 'x-fd-household': 'gone-1' } }));
    expect(res.status).toBe(410);
  });
});

describe('batches', () => {
  it('runs a batch in one transaction: when one statement fails, the statements before it are rolled back', async () => {
    await runInDurableObject(objectOf('batch-1'), async (_, state) => {
      migrate(state.storage, MIGRATIONS);
      const db = openDb(state.storage);
      const member = (id: string) => ({ id, name: id, color: '#3D74F2', kid: false, stars: false, position: 0 });

      await expect(db.batch([db.insert(schema.members).values(member('ada')), db.insert(schema.members).values(member('ada'))])).rejects.toThrow();
      expect(await db.select().from(schema.members)).toEqual([]);

      await db.batch([db.insert(schema.members).values(member('ada')), db.insert(schema.members).values(member('ben'))]);
      expect((await db.select({ id: schema.members.id }).from(schema.members)).map((r) => r.id).sort()).toEqual(['ada', 'ben']);
    });
  });
});

describe('alarms', () => {
  it('the alarm runs the nightly job when it is due, and sets the next nightly alarm', async () => {
    await runInDurableObject(objectOf(HOME), async (_, state) => {
      state.storage.sql.exec("INSERT INTO _fd_meta (key, value) VALUES ('last_nightly', '0') ON CONFLICT(key) DO UPDATE SET value = '0'");
      const timezone = (await loadHousehold(openDb(state.storage)))!.timezone;
      // production settings, so the object schedules its alarms (ENV=local never does)
      const obj = new (makeHouseholdDO({ defaultEntitlements: SELF_ENTITLEMENTS }))(state, { ...bindings, ...PRODUCTION } as never);
      await obj.alarm!();

      const ran = lastNightly(state.storage);
      expect(Date.now() - ran).toBeLessThan(60_000);
      expect(await state.storage.getAlarm()).toBe(nextNightlySlot(timezone, ran));
    });
  });

  it('a set alarm runs the object’s alarm handler, and then no alarm is left', async () => {
    await runInDurableObject(objectOf(HOME), async (_, state) => {
      state.storage.sql.exec("INSERT INTO _fd_meta (key, value) VALUES ('last_nightly', '0') ON CONFLICT(key) DO UPDATE SET value = '0'");
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    expect(await runDurableObjectAlarm(objectOf(HOME))).toBe(true);
    await runInDurableObject(objectOf(HOME), (_, state) => {
      expect(Date.now() - lastNightly(state.storage)).toBeLessThan(60_000);
    });
    expect(await runDurableObjectAlarm(objectOf(HOME))).toBe(false);
  });

  it('an ICS feed that is due runs the feeds job, not the nightly one, and the nightly marker stays where it was', async () => {
    const FEED = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:due-feed@example.org', 'DTSTART:20260305T140000Z', 'DTEND:20260305T150000Z', 'SUMMARY:Due feed', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const asked: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      asked.push(url.href);
      if (url.hostname === 'cloudflare-dns.com') {
        return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] });
      }
      return new Response(FEED, { status: 200, headers: { etag: '"due"' } });
    });
    try {
      await runInDurableObject(objectOf(HOME), async (_, state) => {
        const now = Date.now();
        const db = openDb(state.storage);
        // the nightly marker is a day ahead, so the nightly is not due; a nightly run anyway would move it to now
        const marker = now + 86_400_000;
        state.storage.sql.exec("INSERT INTO _fd_meta (key, value) VALUES ('last_nightly', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(marker));
        await db.delete(calendarSubscriptions);
        await db.insert(calendarSubscriptions).values({
          id: 'sub-due',
          name: 'School',
          url_sealed: await encryptToken('https://feeds.example.com/school.ics?key=dd11', bindings.SESSION_KEY),
          host: 'feeds.example.com',
          tail: 'dd11',
          color: null,
          member_ids: ['felix'],
          added_by: null,
          created_at: now,
          last_synced_at: null,
          last_error: null,
          etag: null,
          last_modified: null,
          next_sync_at: now - 60_000,
          failures: 0,
        });
        const obj = new (makeHouseholdDO({ defaultEntitlements: SELF_ENTITLEMENTS }))(state, { ...bindings, ...PRODUCTION } as never);
        await obj.alarm!();
        expect(asked.some((u) => u.startsWith('https://feeds.example.com/school.ics'))).toBe(true);
        expect(lastNightly(state.storage)).toBe(marker);
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('runJob("ics") is the feeds job, and reports as ics', async () => {
    const report = await householdRpc().runJob('ics');
    expect(report.job).toBe('ics');
  });

  it('when Google refuses every call, the sync and the nightly run keep their other parts, and the next alarm is set', async () => {
    await resetGoogle();
    await connectAccount();
    stubGoogle(() => json({ error: { message: 'backendError' } }, 500));
    await runInDurableObject(objectOf(HOME), async (_, state) => {
      const timezone = (await loadHousehold(openDb(state.storage)))!.timezone;
      const obj = new (makeHouseholdDO({ defaultEntitlements: SELF_ENTITLEMENTS }))(state, { ...bindings, ...PRODUCTION } as never);

      const report = await obj.runJob('sync');
      // the calendar read cache records a failure in its sync state rather than throwing, so the part itself reports ok
      const failures = state.storage.sql.exec<{ error: string }>('SELECT error FROM cal_sync_state WHERE error IS NOT NULL').toArray();
      expect(failures.length).toBeGreaterThan(0);
      expect(report.parts.filter((p) => p.ok).map((p) => p.name)).toEqual(expect.arrayContaining(['chores-tasks', 'lists', 'member-chores', 'meals-calendar']));

      await obj.alarm!();
      // with a Google connection the next wake is at most five minutes away (the nightly slot is never later than that)
      const alarm = await state.storage.getAlarm();
      expect(alarm).not.toBeNull();
      expect(alarm! > Date.now()).toBe(true);
      expect(alarm! - Date.now()).toBeLessThanOrEqual(FIVE_MINUTES);
      expect(timezone).toEqual(expect.any(String));
    });
  });
});
