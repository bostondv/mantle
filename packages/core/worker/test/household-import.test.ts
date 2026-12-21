import { beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdResponse } from '@fd/shared';
import { householdSql, householdSummary, checkHouseholdFile, type HouseholdFile } from '../../../../scripts/household-sql.ts';
import { EXAMPLE, loadExampleHousehold } from './household.ts';
import { env, signedInRequest } from './helpers.ts';

const AT = Date.parse('2026-10-13T12:00:00-04:00');
const opts = { at: AT, by: 'import', log: true };
const file = (over: Partial<HouseholdFile> = {}): HouseholdFile => ({ ...structuredClone(EXAMPLE), ...over });

beforeEach(loadExampleHousehold);

describe('household import: the SQL it writes (scripts/household-sql.ts)', () => {
  it('upserts the settings row and one member row per member, then logs the import', () => {
    const sql = householdSql(EXAMPLE, opts);
    expect(sql).toHaveLength(1 + EXAMPLE.members.length + 1);
    expect(sql[0]).toMatch(/^INSERT INTO household_settings \(id, name, timezone, location_name, lat, lon, calendar, grocery_list, primary_member, updated_at, updated_by\) VALUES \(1, 'Home', 'America\/Toronto', 'Toronto', 43\.6532, -79\.3832, 'mock-family', 'groceries', 'morgan', \d+, 'import'\) ON CONFLICT\(id\) DO UPDATE SET/);
    expect(sql[1]).toContain("VALUES ('morgan', 'Morgan', '#3D74F2', 'morgan@example.com', 0, 0, 'mock-morgan', 'morgan', '1983-10-20', 0, NULL)");
    expect(sql[1]).toContain('ON CONFLICT(id) DO UPDATE SET');
    expect(sql[1]).toContain('archived_at = NULL');
    expect(sql.at(-1)).toMatch(/^INSERT INTO household_log \(at, by, action, detail\) VALUES \(\d+, 'import', 'import', /);
  });

  it('leaves the log out for the seed', () => {
    expect(householdSql(EXAMPLE, { ...opts, log: false }).some((s) => s.includes('household_log'))).toBe(false);
  });

  it('lower-cases emails, keeps colours as given, and escapes quotes in names', () => {
    const sql = householdSql(file({ name: "O'Brien's", members: [{ id: 'kim', name: "Kim O'Neil", color: '#ABCDEF', email: 'Kim@Example.COM' }] }), opts);
    expect(sql[0]).toContain("'O''Brien''s'");
    expect(sql[1]).toContain("'Kim O''Neil', '#ABCDEF', 'kim@example.com'");
  });

  it('writes a birthday when the file gives one, NULL when not, and a re-import keeps the current one', () => {
    const sql = householdSql(file({ members: [{ id: 'kim', name: 'Kim', color: '#ABCDEF', email: 'kim@example.com', birthday: '2024-02-29' }, { id: 'lee', name: 'Lee', color: '#ABCDEF', kid: true }] }), opts);
    expect(sql[1]).toContain("'kim@example.com', 0, 0, NULL, NULL, '2024-02-29', 0, NULL)");
    expect(sql[2]).toContain("('lee', 'Lee', '#ABCDEF', NULL, 1, 0, NULL, NULL, NULL, 1, NULL)");
    expect(sql[1]).toContain('birthday = COALESCE(excluded.birthday, birthday)');
  });

  it('refuses a birthday that is not a real date, is before 1900 or is in the future', () => {
    const member = (birthday: string) => file({ members: [{ id: 'kim', name: 'Kim', color: '#ABCDEF', email: 'kim@example.com', birthday }] });
    expect(() => householdSql(member('2025-02-30'), opts)).toThrow(/birthday/);
    expect(() => householdSql(member('2025-2-3'), opts)).toThrow(/birthday/);
    expect(() => householdSql(member('1899-12-31'), opts)).toThrow(/birthday/);
    expect(() => householdSql(member('2999-01-01'), opts)).toThrow(/birthday/);
    expect(() => householdSql(member('1983-10-20'), opts)).not.toThrow();
  });

  it('a re-import without location, calendar or groceryList keeps those columns', () => {
    const sql = householdSql({ name: 'Home', timezone: 'America/Toronto', members: EXAMPLE.members }, opts);
    const update = sql[0]!.slice(sql[0]!.indexOf('DO UPDATE SET'));
    expect(update).not.toContain('location_name');
    expect(update).not.toContain('calendar =');
    expect(update).not.toContain('grocery_list');
    expect(update).toContain('timezone = excluded.timezone');
  });

  it('refuses what the app would refuse', () => {
    expect(() => checkHouseholdFile(file({ timezone: 'Mars/Olympus' }))).toThrow('timezone');
    expect(() => checkHouseholdFile(file({ location: { name: 'X', lat: 100, lon: 0 } }))).toThrow('location.lat');
    expect(() => checkHouseholdFile(file({ members: [] }))).toThrow('members');
    expect(() => checkHouseholdFile(file({ members: [{ id: 'Bad Id', name: 'x', color: '#000000' }] }))).toThrow('members[0].id');
    expect(() => checkHouseholdFile(file({ members: [{ id: 'a', name: 'x', color: 'blue' }] }))).toThrow('members[0].color');
    expect(() => checkHouseholdFile(file({ members: [{ id: 'k', name: 'Kid', color: '#000000', kid: true, email: 'k@example.com' }] }))).toThrow('kids cannot have an email');
    expect(() => checkHouseholdFile(file({ members: [{ id: 'a', name: 'A', color: '#000000', email: 'same@example.com' }, { id: 'b', name: 'B', color: '#000000', email: 'SAME@example.com' }] })))
      .toThrow('the same address is on two members');
    expect(() => checkHouseholdFile(file({ members: [{ id: 'a', name: 'A', color: '#000000' }, { id: 'a', name: 'B', color: '#000000' }] }))).toThrow('appears twice');
  });

  it('the summary names members and their roles, and never prints an address', () => {
    const text = householdSummary(EXAMPLE).join('\n');
    expect(text).toContain('morgan');
    expect(text).toContain('kid, stars on');
    expect(text).toContain('4 members (2 can sign in).');
    expect(text).toContain('(2 can sign in)');
    expect(text).not.toContain('@');
  });
});

describe('household import: the SQL runs against D1', () => {
  it('loads a changed file: settings, a new adult, a kid, and an email change; then the app reads it', async () => {
    const changed = file({
      name: 'The Lakeshores',
      calendar: 'family@group.calendar.google.com',
      members: [
        ...EXAMPLE.members.map((m) => (m.id === 'jamie' ? { ...m, email: 'jamie.two@example.com' } : m)),
        { id: 'kim', name: 'Kim', color: '#7C5CFA', email: 'kim@example.com', stars: false },
      ],
    });
    await env.DB.batch(householdSql(changed, opts).map((s) => env.DB.prepare(s)));
    const as = await signedInRequest('morgan');
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.name).toBe('The Lakeshores');
    expect(h.calendar).toBe('family@group.calendar.google.com');
    expect(h.members.map((m) => m.id)).toEqual(['morgan', 'jamie', 'nora', 'felix', 'kim']);
    expect(h.members.find((m) => m.id === 'jamie')?.email).toBe('jamie.two@example.com');
  });

  it('re-running the same file is idempotent, and un-archives a member it lists', async () => {
    await env.DB.batch(householdSql(EXAMPLE, { ...opts, log: false }).map((s) => env.DB.prepare(s)));
    await env.DB.prepare("UPDATE members SET archived_at = 1 WHERE id = 'felix'").run();
    await env.DB.batch(householdSql(EXAMPLE, { ...opts, log: false }).map((s) => env.DB.prepare(s)));
    const as = await signedInRequest('morgan');
    const h = await as.json<HouseholdResponse>(await as.get('/api/household'));
    expect(h.members.map((m) => m.id)).toEqual(['morgan', 'jamie', 'nora', 'felix']);
  });
});
