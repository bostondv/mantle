import type { HouseholdConfig } from '@fd/shared';

/**
 * The calendars the household reads and writes: the family calendar (the household's `calendar`, else the account's
 * primary) and each active member's own calendar (members.calendar). A member without one is never chosen for an event.
 */
export interface CalendarSet {
  family: string;
  /** calendar id -> the member who owns it (member calendars only; the family calendar has no owner) */
  owners: Map<string, string>;
  /** member id -> their calendar id */
  memberCalendar: Map<string, string>;
  /**
   * calendar id -> the adult whose Google connection reads and writes it: the primary for the family calendar, the
   * member's calendar_owner for a member calendar (the primary when it has none).
   */
  connections: Map<string, string>;
}

export function calendarSet(h: HouseholdConfig): CalendarSet {
  const family = h.calendar || 'primary';
  const owners = new Map<string, string>();
  const memberCalendar = new Map<string, string>();
  const connections = new Map<string, string>([[family, h.primaryMember]]);
  for (const m of h.members) {
    if (!m.calendar) continue;
    memberCalendar.set(m.id, m.calendar);
    if (m.calendar !== family && !owners.has(m.calendar)) {
      owners.set(m.calendar, m.id);
      connections.set(m.calendar, m.calendarOwner ?? h.primaryMember);
    }
  }
  return { family, owners, memberCalendar, connections };
}

/** Every calendar to read: the family calendar, then each member calendar, once each. */
export const readCalendars = (c: CalendarSet): string[] => [...new Set([c.family, ...c.memberCalendar.values()])];

/** The ids of members who have a calendar of their own, in household order. */
export const calendarMemberIds = (h: HouseholdConfig): string[] => h.members.filter((m) => m.calendar).map((m) => m.id);

/**
 * Where a new event goes: exactly one member with a calendar -> that member's calendar; anyone else (nobody, several
 * people, or a member without a calendar) -> the family calendar, tagged with its members.
 */
export function writeCalendar(c: CalendarSet, memberIds: string[]): string {
  const own = memberIds.length === 1 ? c.memberCalendar.get(memberIds[0]!) : undefined;
  return own ?? c.family;
}

/** Who an event on `calendarId` belongs to: the owner of a member calendar, else the event's own fd_members tag. */
export function attribute(c: CalendarSet, calendarId: string, tag: string[]): string[] {
  const owner = c.owners.get(calendarId);
  return owner ? [owner] : tag;
}

export const sameMembers = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));
