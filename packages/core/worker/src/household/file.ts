/**
 * The household file (household.json, or the committed household.example.json) as SQL for the household tables.
 * Pure: no I/O. The household object runs it on an import (operator setup, household/do.ts importFile); the scripts and the
 * test setup reach it through scripts/household-sql.ts.
 *
 * Upserts: settings are row 1; members are keyed by id, and a member listed again comes back (un-archived) with the
 * file's values. Members missing from the file are left alone. Emails are lower-cased and must be unique. A birthday
 * the file leaves out keeps the member's current one (the file sets birthdays, the app clears them).
 * The primary member is the file's first adult, on a new household only: a re-import keeps the current primary. A
 * member's calendar (when the file gives one) is read and written with its own connection for an adult, and with the
 * primary's for a kid; a re-import keeps an owner the member already has.
 */

import { isBirthdayText } from '../calendar/birthdays.ts';

export interface HouseholdFileMember {
  id: string;
  name: string;
  color: string;
  email?: string;
  calendar?: string;
  kid?: boolean;
  stars?: boolean;
  /** 'YYYY-MM-DD' with the birth year (shown as the age). Absent: unchanged on a re-import. */
  birthday?: string;
}

export interface HouseholdFile {
  name: string;
  timezone: string;
  /** Weather location. Needed the first time (the settings row is created with it); optional after that. */
  location?: { name: string; lat: number; lon: number };
  /** Google calendar id or email for the family calendar. Absent: unchanged (new household: primary). */
  calendar?: string;
  /** App list id for groceries (not a Google Tasks id). Absent: unchanged (new household: the list marked shopping). */
  groceryList?: string;
  members: HouseholdFileMember[];
}

export interface HouseholdSqlOptions {
  /** epoch ms, for updated_at and the log */
  at: number;
  /** who the change is for: 'import' or 'seed' (members.updated_by and the log's `by`) */
  by: string;
  /** append a household_log row (the import does, the seed does not) */
  log: boolean;
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COLOUR = /^#[0-9a-fA-F]{6}$/;

/** One SQL string literal: single quotes doubled. */
export function sqlText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlNumber(value: number, what: string): string {
  if (!Number.isFinite(value)) throw new Error(`${what} must be a finite number`);
  return String(value);
}

/** Throws with the first problem. Returns the file with emails lower-cased. */
export function checkHouseholdFile(file: HouseholdFile): HouseholdFile {
  if (!file || typeof file !== 'object') throw new Error('the file must be a JSON object');
  if (typeof file.name !== 'string' || !file.name.trim() || file.name.length > 60) throw new Error('name: a non-empty name up to 60 characters');
  if (typeof file.timezone !== 'string' || !isZone(file.timezone)) throw new Error(`timezone: "${String(file.timezone)}" is not an IANA time zone`);
  if (file.location !== undefined) {
    const l = file.location;
    if (!l || typeof l.name !== 'string' || !l.name.trim()) throw new Error('location.name: required');
    if (typeof l.lat !== 'number' || l.lat < -90 || l.lat > 90) throw new Error('location.lat: a number from -90 to 90');
    if (typeof l.lon !== 'number' || l.lon < -180 || l.lon > 180) throw new Error('location.lon: a number from -180 to 180');
  }
  if (file.calendar !== undefined && (typeof file.calendar !== 'string' || !file.calendar.trim())) throw new Error('calendar: a calendar id or email');
  if (file.groceryList !== undefined && (typeof file.groceryList !== 'string' || !file.groceryList.trim())) throw new Error('groceryList: an app list id');
  if (!Array.isArray(file.members) || file.members.length === 0) throw new Error('members: at least one member');

  const ids = new Set<string>();
  const emails = new Set<string>();
  const members = file.members.map((m, i) => {
    const where = `members[${i}]`;
    if (typeof m.id !== 'string' || !ID.test(m.id)) throw new Error(`${where}.id: lower-case letters, digits and hyphens, starting with a letter or digit`);
    if (ids.has(m.id)) throw new Error(`${where}.id: "${m.id}" appears twice`);
    ids.add(m.id);
    if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 40) throw new Error(`${where}.name: a non-empty name up to 40 characters`);
    if (typeof m.color !== 'string' || !COLOUR.test(m.color)) throw new Error(`${where}.color: a colour like #3D74F2`);
    if (m.kid && m.email) throw new Error(`${where}: kids cannot have an email`);
    if (m.birthday !== undefined && (!isBirthdayText(m.birthday) || m.birthday > todayIso())) {
      throw new Error(`${where}.birthday: a real date, YYYY-MM-DD, from 1900 and not in the future`);
    }
    let email: string | undefined;
    if (m.email !== undefined) {
      email = String(m.email).trim().toLowerCase();
      if (!EMAIL.test(email)) throw new Error(`${where}.email: not an email address`);
      if (emails.has(email)) throw new Error(`${where}.email: the same address is on two members`);
      emails.add(email);
    }
    return { ...m, ...(email ? { email } : {}) };
  });
  if (!members.some((m) => !m.kid && m.email)) throw new Error('members: at least one adult with an email (the primary member)');
  return { ...file, members };
}

/** The primary member of a file: its first adult (checkHouseholdFile guarantees one). */
export function primaryOf(file: HouseholdFile): string {
  return file.members.find((m) => !m.kid && m.email)!.id;
}

/** Today as 'YYYY-MM-DD' (UTC, as the CLI runs on the laptop): the newest birthday a file may give. */
const todayIso = (): string => new Date().toISOString().slice(0, 10);

function isZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Statements that load the file: settings (row 1), each member (upsert), and optionally one log row. */
export function householdSql(input: HouseholdFile, opts: HouseholdSqlOptions): string[] {
  const file = checkHouseholdFile(input);
  const by = sqlText(opts.by);
  const at = sqlNumber(opts.at, 'at');

  const cols = ['id', 'name', 'timezone', 'location_name', 'lat', 'lon', 'calendar', 'grocery_list', 'primary_member', 'updated_at', 'updated_by'];
  const vals = [
    '1',
    sqlText(file.name.trim()),
    sqlText(file.timezone),
    file.location ? sqlText(file.location.name.trim()) : 'NULL',
    file.location ? sqlNumber(file.location.lat, 'location.lat') : 'NULL',
    file.location ? sqlNumber(file.location.lon, 'location.lon') : 'NULL',
    file.calendar !== undefined ? sqlText(file.calendar.trim()) : 'NULL',
    file.groceryList !== undefined ? sqlText(file.groceryList.trim()) : 'NULL',
    sqlText(primaryOf(file)),
    at,
    by,
  ];
  // a field the file leaves out keeps its value on a re-import
  const update = [
    'name = excluded.name',
    'timezone = excluded.timezone',
    ...(file.location ? ['location_name = excluded.location_name', 'lat = excluded.lat', 'lon = excluded.lon'] : []),
    ...(file.calendar !== undefined ? ['calendar = excluded.calendar'] : []),
    ...(file.groceryList !== undefined ? ['grocery_list = excluded.grocery_list'] : []),
    'updated_at = excluded.updated_at',
    'updated_by = excluded.updated_by',
  ];
  const out = [
    `INSERT INTO household_settings (${cols.join(', ')}) VALUES (${vals.join(', ')}) ON CONFLICT(id) DO UPDATE SET ${update.join(', ')};`,
  ];

  const primary = primaryOf(file);
  const mCols = ['id', 'name', 'color', 'email', 'kid', 'stars', 'calendar', 'calendar_owner', 'birthday', 'position', 'archived_at'];
  file.members.forEach((m, position) => {
    const row = [
      sqlText(m.id),
      sqlText(m.name.trim()),
      sqlText(m.color),
      m.email ? sqlText(m.email) : 'NULL',
      m.kid ? '1' : '0',
      m.stars ? '1' : '0',
      m.calendar ? sqlText(m.calendar) : 'NULL',
      m.calendar ? sqlText(m.kid ? primary : m.id) : 'NULL',
      m.birthday ? sqlText(m.birthday) : 'NULL',
      String(position),
      'NULL',
    ];
    out.push(
      `INSERT INTO members (${mCols.join(', ')}) VALUES (${row.join(', ')}) ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, email = excluded.email, kid = excluded.kid, stars = excluded.stars, calendar = excluded.calendar, calendar_owner = CASE WHEN excluded.calendar IS NULL THEN NULL ELSE COALESCE(calendar_owner, excluded.calendar_owner) END, birthday = COALESCE(excluded.birthday, birthday), position = excluded.position, archived_at = NULL;`,
    );
  });

  if (opts.log) {
    const detail = sqlText(JSON.stringify({ members: file.members.length, file: 'household import' }));
    out.push(`INSERT INTO household_log (at, by, action, detail) VALUES (${at}, ${by}, 'import', ${detail});`);
  }
  return out;
}

/** The summary the CLI prints: names and roles, never an email address. */
export function householdSummary(input: HouseholdFile): string[] {
  const file = checkHouseholdFile(input);
  const lines = [`${file.name.trim()}, ${file.timezone}${file.location ? `, ${file.location.name}` : ''}`];
  for (const m of file.members) {
    const role = m.kid ? 'kid' : 'adult';
    const signIn = m.kid ? '' : m.email ? ', signs in' : ', no email (cannot sign in)';
    lines.push(`  ${m.id.padEnd(12)} ${m.name.padEnd(12)} ${role}${signIn}${m.stars ? ', stars on' : ''}`);
  }
  const adults = file.members.filter((m) => !m.kid && m.email).length;
  lines.push(`${file.members.length} members (${adults} can sign in).`);
  lines.push(`primary: ${file.members.find((m) => m.id === primaryOf(file))!.name}`);
  return lines;
}
