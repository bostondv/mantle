import { describe, expect, it } from 'vitest';
import type { CalendarEvent, HouseholdConfig } from '@fd/shared';
import { attribute, calendarMemberIds, calendarSet, readCalendars, sameMembers, writeCalendar } from '../src/calendar/calendars.ts';
import { decodeEventId, encodeEventId, eventMaster } from '../src/calendar/ids.ts';
import { mergeSourced, publish, type Sourced } from '../src/calendar/model.ts';

const house = (over: Partial<HouseholdConfig> = {}): HouseholdConfig => ({
  name: 'Home',
  timezone: 'America/Toronto',
  primaryMember: 'morgan',
  location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
  groceryList: '',
  calendar: 'family@group.calendar.google.com',
  members: [
    { id: 'morgan', name: 'Morgan', color: '#3D74F2', calendar: 'morgan@example.com' },
    { id: 'jamie', name: 'Jamie', color: '#E2508F', calendar: 'family@group.calendar.google.com' },
    { id: 'nora', name: 'Nora', color: '#1FA36E' },
  ],
  ...over,
});
const cals = calendarSet(house());

describe('event ids', () => {
  it('round trips a calendar id that is an email, and an occurrence id', () => {
    const id = encodeEventId('morgan@example.com', 'piano1@2026-10-12');
    expect(id.slice(0, id.indexOf('.'))).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeEventId(id)).toEqual({ calendarId: 'morgan@example.com', eventId: 'piano1@2026-10-12' });
    expect(eventMaster('piano1@2026-10-12')).toBe('piano1');
  });

  it('round trips a calendar id with unicode', () => {
    const id = encodeEventId('famille-Montréal', 'ev-1');
    expect(decodeEventId(id)).toEqual({ calendarId: 'famille-Montréal', eventId: 'ev-1' });
  });

  it.each([
    ['no separator', 'bW9jay1mYW1pbHk'],
    ['an empty calendar part', '.ev-1'],
    ['a calendar part that is not base64url', '!!!.ev-1'],
    ['an event part with a slash', 'bW9jay1mYW1pbHk.ev/1'],
    ['a space in the event part', 'bW9jay1mYW1pbHk.ev 1'],
    ['a padded calendar part', 'bW9jay1mYW1pbHk=.ev-1'],
    ['a truncated calendar part', 'bW9jay1mYW1pb.ev-1'],
    ['an empty event part', 'bW9jay1mYW1pbHk.'],
  ])('refuses %s', (_, id) => {
    expect(decodeEventId(id)).toBeNull();
  });
});

describe('where events are read and written', () => {
  it('reads the family calendar first, then each member calendar, once each', () => {
    expect(readCalendars(cals)).toEqual(['family@group.calendar.google.com', 'morgan@example.com']);
  });

  it('lists the members who have a calendar, in household order', () => {
    expect(calendarMemberIds(house())).toEqual(['morgan', 'jamie']);
  });

  it('writes one member to their calendar; several, nobody, or a member without one go to the family calendar', () => {
    expect(writeCalendar(cals, ['morgan'])).toBe('morgan@example.com');
    expect(writeCalendar(cals, ['morgan', 'jamie'])).toBe('family@group.calendar.google.com');
    expect(writeCalendar(cals, [])).toBe('family@group.calendar.google.com');
    expect(writeCalendar(cals, ['nora'])).toBe('family@group.calendar.google.com');
  });

  it('attributes a member calendar event to its owner, and a family event to its tag', () => {
    expect(attribute(cals, 'morgan@example.com', [])).toEqual(['morgan']);
    expect(attribute(cals, 'morgan@example.com', ['nora'])).toEqual(['morgan']);
    expect(attribute(cals, 'family@group.calendar.google.com', ['jamie', 'nora'])).toEqual(['jamie', 'nora']);
    // a calendar that is no member's: the tag says who
    expect(attribute(cals, 'some-other-cal', ['felix'])).toEqual(['felix']);
  });

  it('compares member lists without order', () => {
    expect(sameMembers(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameMembers(['a'], ['a', 'b'])).toBe(false);
    expect(sameMembers([], [])).toBe(true);
  });
});

function ev(over: Partial<CalendarEvent> & { id: string }): CalendarEvent {
  return {
    calendar_id: 'x',
    title: 'Event',
    start: '2026-10-12T10:00:00-04:00',
    end: '2026-10-12T11:00:00-04:00',
    all_day: false,
    member_ids: [],
    ...over,
  };
}

describe('merging copies of an event', () => {
  const FAM = 'family@group.calendar.google.com';
  const copy = (calendarId: string, e: CalendarEvent, ical: string | null): Sourced => ({ calendarId, ical, event: e });

  it('shows one event for copies with the same iCalUID and start, on the family copy, with every member', () => {
    const merged = mergeSourced(
      [
        copy('morgan@example.com', ev({ id: 'b1', calendar_id: 'morgan@example.com', member_ids: ['morgan'] }), 'joint@x'),
        copy(FAM, ev({ id: 'f1', calendar_id: FAM, member_ids: ['jamie'] }), 'joint@x'),
      ],
      FAM,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: encodeEventId(FAM, 'f1'), calendar_id: FAM, member_ids: ['jamie', 'morgan'] });
  });

  it('keeps copies with different starts apart (a moved instance is a different event)', () => {
    const merged = mergeSourced(
      [
        copy(FAM, ev({ id: 'r@2026-10-12', start: '2026-10-12T10:00:00-04:00' }), 'series@x'),
        copy(FAM, ev({ id: 'r@2026-10-13', start: '2026-10-13T10:00:00-04:00' }), 'series@x'),
      ],
      FAM,
    );
    expect(merged.map((e) => e.start)).toEqual(['2026-10-12T10:00:00-04:00', '2026-10-13T10:00:00-04:00']);
  });

  it('does not merge events without an iCalUID, even with the same id in two calendars', () => {
    const merged = mergeSourced(
      [copy(FAM, ev({ id: 'same' }), null), copy('morgan@example.com', ev({ id: 'same', calendar_id: 'morgan@example.com' }), null)],
      FAM,
    );
    expect(merged).toHaveLength(2);
  });

  it('uses the first copy when no copy is on the family calendar', () => {
    const merged = mergeSourced(
      [
        copy('morgan@example.com', ev({ id: 'b1', calendar_id: 'morgan@example.com', member_ids: ['morgan'] }), 'j@x'),
        copy('jamie@example.com', ev({ id: 'a1', calendar_id: 'jamie@example.com', member_ids: ['jamie'] }), 'j@x'),
      ],
      FAM,
    );
    expect(merged[0]).toMatchObject({ calendar_id: 'morgan@example.com', member_ids: ['morgan', 'jamie'] });
  });

  it('publishes the series id with the calendar too', () => {
    const e = publish(copy(FAM, ev({ id: 'r@2026-10-12', series_id: 'r' }), null));
    expect(e).toMatchObject({ id: encodeEventId(FAM, 'r@2026-10-12'), series_id: encodeEventId(FAM, 'r') });
    expect(publish(copy(FAM, ev({ id: 'one' }), null))).not.toHaveProperty('series_id');
  });
});
