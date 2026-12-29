// The household (settings and members) lives in the household's own database (household_settings, members). Every request
// reads it from there (the app's first middleware, household/app.ts): no cache, so a write is seen at once. The helpers
// below take it as their first argument.
import { asc, eq, isNull } from 'drizzle-orm';
import type { HouseholdConfig, Member } from '@fd/shared';
import type { Db } from './db/index.ts';
import { householdSettings, members as membersTable } from './db/schema.ts';
import { mealsCalendarOf } from './meals/settings.ts';

type MemberRow = typeof membersTable.$inferSelect;

/** Shape of a member as the app sees it: optional fields are absent (not null), as in household.json. */
export function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    ...(row.email ? { email: row.email } : {}),
    ...(row.calendar ? { calendar: row.calendar } : {}),
    ...(row.calendar && row.calendar_owner ? { calendarOwner: row.calendar_owner } : {}),
    ...(row.kid ? { kid: true } : {}),
    ...(row.stars ? { stars: true } : {}),
    ...(row.birthday ? { birthday: row.birthday } : {}),
  };
}

/** The household from the database, or null when it is not set up (no settings row, or no active members). */
export async function loadHousehold(db: Db): Promise<HouseholdConfig | null> {
  const s = await db.select().from(householdSettings).where(eq(householdSettings.id, 1)).get();
  if (!s) return null;
  const rows = await db
    .select()
    .from(membersTable)
    .where(isNull(membersTable.archived_at))
    .orderBy(asc(membersTable.position), asc(membersTable.id))
    .all();
  if (!rows.length) return null;
  return {
    name: s.name,
    timezone: s.timezone,
    primaryMember: s.primary_member,
    location: { name: s.location_name, lat: s.lat, lon: s.lon },
    groceryList: s.grocery_list ?? '',
    choresList: s.chores_list ?? null,
    ...(s.calendar ? { calendar: s.calendar } : {}),
    mealsCalendar: mealsCalendarOf(s),
    ...(s.nav ? { nav: s.nav } : {}),
    frameFamilySettings: s.frame_family_settings,
    members: rows.map(toMember),
  };
}

export function memberById(h: HouseholdConfig, id: string | null | undefined): Member | undefined {
  return id ? h.members.find((m) => m.id === id) : undefined;
}

export function memberByEmail(h: HouseholdConfig, email: string): Member | undefined {
  const e = email.trim().toLowerCase();
  return h.members.find((m) => m.email?.toLowerCase() === e);
}

/** Members who can sign in (have an email). */
export function signInMembers(h: HouseholdConfig): Member[] {
  return h.members.filter((m) => m.email);
}
