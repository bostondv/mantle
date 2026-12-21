import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, kvFamily, kvKept, type MigrateCursor } from '../src/household/legacy.ts';
import { env, frontFetch, householdRpc, requestFor } from './helpers.ts';

/** The test Worker's operator token (packages/core/worker/vitest.config.ts). */
const TOKEN = (env as unknown as { OPERATOR_TOKEN: string }).OPERATOR_TOKEN;

const migrate = (body: unknown, authorization = `Bearer ${TOKEN}`) =>
  frontFetch()(requestFor('/api/operator/migrate', { method: 'POST', body: JSON.stringify(body), headers: { authorization } }));

const BODY = { household_id: 'demo2', owner_email: 'morgan@example.com' };

describe('the legacy import route exists only where a legacy database is bound and the host runs the hosted import', () => {
  it('is 404 on a Worker with no legacy database, whatever the body', async () => {
    expect((await migrate(BODY)).status).toBe(404);
    expect((await migrate({ nonsense: true })).status).toBe(404);
  });

  it('is 404 on the self-hosted front even when a legacy database is bound (only the hosted front imports)', async () => {
    const res = await frontFetch({ LEGACY_DB: env.DB as unknown as D1Database })(
      requestFor('/api/operator/migrate', { method: 'POST', body: JSON.stringify(BODY), headers: { authorization: `Bearer ${TOKEN}` } }),
    );
    expect(res.status).toBe(404);
  });

  it('checks the operator token before anything else', async () => {
    expect((await migrate(BODY, 'Bearer not-the-token')).status).toBe(401);
  });
});

describe('the household object imports rows (importTables)', () => {
  it('lists its own tables and their columns, and no runtime table', async () => {
    const rpc = householdRpc('demo2');
    const res = await rpc.importTables({ op: 'inspect' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const sessions = res.tables.find((t) => t.name === 'sessions');
    expect(sessions?.columns).toEqual(expect.arrayContaining(['id', 'kind', 'member_id', 'expires_at']));
    expect(res.tables.some((t) => t.name.startsWith('_fd_') || t.name.startsWith('sqlite_'))).toBe(false);
  });

  it('writes a batch in one transaction, and reports the columns it does not have as dropped', async () => {
    const rpc = householdRpc('demo2');
    const now = 1_790_000_000_000;
    const res = await rpc.importTables({
      op: 'write',
      tables: [
        {
          name: 'sessions',
          columns: ['id', 'kind', 'member_id', 'device_name', 'user_agent', 'created_at', 'last_seen_at', 'expires_at', 'retired_column'],
          rows: [['session-a', 'phone', 'morgan', 'Kitchen phone', null, now, now, now + 86_400_000, 'legacy only']],
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.tables[0]).toMatchObject({ name: 'sessions', count: 1, inserted: 1, dropped: ['retired_column'] });
    expect(res.tables[0]!.columns).not.toContain('retired_column');
  });

  it('refuses the whole batch when a table is unknown or a row does not match its columns: nothing is written', async () => {
    const rpc = householdRpc('demo2');
    const before = (await rpc.importTables({ op: 'inspect' })) as { ok: true; tables: { name: string; count: number }[] };
    const count = (name: string) => before.tables.find((t) => t.name === name)?.count ?? -1;
    const sessionsBefore = count('sessions');

    const unknown = await rpc.importTables({
      op: 'write',
      tables: [
        { name: 'sessions', columns: ['id', 'kind', 'device_name', 'created_at', 'last_seen_at', 'expires_at'], rows: [['s-b', 'phone', 'Tablet', 1, 1, 2]] },
        { name: 'not_a_table', columns: ['id'], rows: [['x']] },
      ],
    });
    expect(unknown.ok).toBe(false);

    const shape = await rpc.importTables({ op: 'write', tables: [{ name: 'sessions', columns: ['id', 'kind'], rows: [['only-one-cell']] }] });
    expect(shape.ok).toBe(false);

    const after = (await rpc.importTables({ op: 'inspect' })) as { ok: true; tables: { name: string; count: number }[] };
    expect(after.tables.find((t) => t.name === 'sessions')?.count).toBe(sessionsBefore);
  });

  it('stores keys with their expiry and clears the tables and keys when asked', async () => {
    const rpc = householdRpc('demo2');
    const start = (await rpc.importTables({ op: 'inspect' })) as { ok: true; kv: number };
    const now = Date.now();
    const kv = await rpc.importTables({
      op: 'write',
      kv: [
        { key: 'google:account', value: 'sealed-value', expires_at: null },
        { key: 'lists:migrated', value: new TextEncoder().encode('1').buffer as ArrayBuffer, expires_at: now + 60_000 },
      ],
    });
    expect(kv).toMatchObject({ ok: true, kv: start.kv + 2 });

    const cleared = await rpc.importTables({ op: 'write', clear: true });
    expect(cleared).toMatchObject({ ok: true, kv: 0 });
    const inspected = (await rpc.importTables({ op: 'inspect' })) as { ok: true; tables: { name: string; count: number }[] };
    expect(inspected.tables.find((t) => t.name === 'sessions')?.count).toBe(0);
  });

  it('recounts the photo bytes from the objects the household holds', async () => {
    const res = await householdRpc('demo2').importTables({ op: 'write', photoBytes: true });
    expect(res).toMatchObject({ ok: true, photoBytes: 0 });
  });
});

describe('the legacy key and cursor helpers', () => {
  it('keeps the household keys and drops the expiring or transient ones', () => {
    for (const key of ['google:member:morgan', 'google:account', 'google:backup', 'chores-sync:last', 'device:abc', 'lists:migrated']) {
      expect(kvKept(key), key).toBe(true);
    }
    for (const key of ['google:access:morgan', 'pair:1234', 'geocode:43.65,-79.38', 'test:state', 'ics:abc']) {
      expect(kvKept(key), key).toBe(false);
    }
  });

  it('groups a key by its family, without its id', () => {
    expect(kvFamily('google:access:morgan')).toBe('google:access');
    expect(kvFamily('google:account')).toBe('google:account');
    expect(kvFamily('device:abc')).toBe('device');
    expect(kvFamily('pair:1234')).toBe('pair');
  });

  it('round-trips a cursor as opaque text, and refuses text that is not one', () => {
    const cursor: MigrateCursor = {
      v: 1,
      household_id: 'demo2',
      phase: 'tables',
      cleared: false,
      t: 3,
      r: 500,
      acc: {
        tables: { sessions: 1 },
        objects: { listed: 0, listedBytes: 0, copied: 0, skipped: 0, copiedBytes: 0, missing: 0 },
        kv: { listed: 0, copied: 0, skipped: 0, byFamily: {} },
        photoBytes: null,
        claimed: 0,
        warnings: [],
      },
    };
    const text = encodeCursor(cursor);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(text)).toEqual(cursor);
    expect(decodeCursor('not a cursor')).toBeNull();
    expect(decodeCursor(encodeCursor({ ...cursor, phase: 'nowhere' as never }))).toBeNull();
  });
});

describe('the fixture calendars (GET /api/test/ics/<name>.ics, ENV=local only)', () => {
  it('serves the school and sports feeds as calendars', async () => {
    const res = await frontFetch()(requestFor('/api/test/ics/school.ics'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/calendar/);
    const text = await res.text();
    expect(text).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=8');
    expect(text).toContain('EXDATE;TZID=America/Toronto:20261019T153000');
    expect(text).toContain('DTSTART;VALUE=DATE:20261015');
    expect((await frontFetch()(requestFor('/api/test/ics/sports.ics'))).status).toBe(200);
  });

  it('answers 404 for any other name, and in every other environment', async () => {
    expect((await frontFetch()(requestFor('/api/test/ics/nope.ics'))).status).toBe(404);
    // a traversal path normalises to a path no route claims: it is not served as a fixture
    expect((await frontFetch()(requestFor('/api/test/ics/../school.ics'))).status).not.toBe(200);
    expect((await frontFetch({ ENV: 'production' })(requestFor('/api/test/ics/school.ics'))).status).toBe(404);
  });
});
