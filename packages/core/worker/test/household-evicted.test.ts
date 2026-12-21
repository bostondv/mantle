// A deleted household stays deleted after its object is evicted. Eviction is simulated with abortAllDurableObjects, which resets
// every object of the file and fails the calls that follow in it: so this file holds that one test, and nothing else.
import { abortAllDurableObjects } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_CONFIG, householdWithPrimary } from './household.ts';
import { householdRpc, inHousehold, objectOf, workerFetch } from './helpers.ts';

describe('an evicted object of a deleted household', () => {
  it('comes back deleted: it refuses, migrates nothing and sets nothing up again', async () => {
    const { id, cookie } = await householdWithPrimary();
    await householdRpc(id).destroy();
    await abortAllDurableObjects(); // evicted: the next request starts a new object, which reads the tombstone in the lobby

    expect(await householdRpc(id).status()).toEqual({ householdId: id, setUp: false, available: false });
    const res = await objectOf(id).fetch(new Request('http://localhost/api/household', { headers: { 'x-fd-household': id, cookie } }));
    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ error: 'household_deleted' });
    expect(await householdRpc(id).create(EXAMPLE_CONFIG)).toEqual({ ok: false, error: 'deleted' });
    expect(await householdRpc(id).createSession({ kind: 'phone', member_id: 'morgan', device_name: null, user_agent: null })).toBeNull();
    expect(await inHousehold(id, (storage) => storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray())).toEqual([]);
    // the front, which never saw this deletion, asks the lobby and answers 410 too
    expect((await workerFetch('/api/household', { headers: { cookie } })).status).toBe(410);
  });
});
