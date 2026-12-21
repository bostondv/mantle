import { describe, expect, it } from 'vitest';
import type { HouseholdConfig, Member } from '@fd/shared';
import {
  birthdayEvents, birthdayIn, birthdayOccurrences, daysBetween, isBirthdayText, isLeapYear, nextBirthday, upcomingBirthdays,
} from '../src/calendar/birthdays.ts';

const house = (members: Member[]): HouseholdConfig =>
  ({ name: 'Home', timezone: 'America/Toronto', primaryMember: 'ann', location: { name: 'Toronto', lat: 43.65, lon: -79.38 }, groceryList: '', choresList: null, members }) as HouseholdConfig;

describe('isBirthdayText', () => {
  it('accepts real dates from 1900 on, leap days included', () => {
    expect(isBirthdayText('1984-10-20')).toBe(true);
    expect(isBirthdayText('1900-01-01')).toBe(true);
    expect(isBirthdayText('2024-02-29')).toBe(true);
  });

  it('refuses dates that do not exist, bad forms and years before 1900', () => {
    expect(isBirthdayText('2025-02-29')).toBe(false);
    expect(isBirthdayText('2025-02-30')).toBe(false);
    expect(isBirthdayText('2025-04-31')).toBe(false);
    expect(isBirthdayText('2025-13-01')).toBe(false);
    expect(isBirthdayText('2025-2-3')).toBe(false);
    expect(isBirthdayText('2025-02-03T00:00')).toBe(false);
    expect(isBirthdayText('1899-12-31')).toBe(false);
    expect(isBirthdayText('')).toBe(false);
    expect(isBirthdayText(null)).toBe(false);
    expect(isBirthdayText(20241020)).toBe(false);
  });
});

describe('leap years and the day a birthday falls on', () => {
  it('knows the Gregorian leap years (1900 is not one, 2000 is)', () => {
    expect([1900, 2000, 2024, 2026, 2028].map(isLeapYear)).toEqual([false, true, true, false, true]);
  });

  it('a 29 February birthday falls on 28 February in a non-leap year', () => {
    expect(birthdayIn('2024-02-29', 2026)).toBe('2026-02-28');
    expect(birthdayIn('2024-02-29', 2028)).toBe('2028-02-29');
    expect(birthdayIn('1984-10-20', 2026)).toBe('2026-10-20');
  });
});

describe('nextBirthday', () => {
  it('is today on the day itself, with the age it turns', () => {
    expect(nextBirthday('1984-10-20', '2026-10-20')).toEqual({ date: '2026-10-20', age: 42, days_until: 0 });
  });

  it('is next year once the day has passed, and counts the days to it', () => {
    expect(nextBirthday('1984-10-20', '2026-10-21')).toEqual({ date: '2027-10-20', age: 43, days_until: 364 });
  });

  it('crosses the year boundary', () => {
    expect(nextBirthday('1990-01-02', '2026-12-30')).toEqual({ date: '2027-01-02', age: 37, days_until: 3 });
  });

  it('a leap-day birthday is 28 February in a non-leap year, then 29 February again', () => {
    expect(nextBirthday('2024-02-29', '2026-02-27')).toEqual({ date: '2026-02-28', age: 2, days_until: 1 });
    expect(nextBirthday('2024-02-29', '2026-02-28')).toEqual({ date: '2026-02-28', age: 2, days_until: 0 });
    expect(nextBirthday('2024-02-29', '2026-03-01')).toEqual({ date: '2027-02-28', age: 3, days_until: 364 });
    expect(nextBirthday('2024-02-29', '2027-12-01')).toEqual({ date: '2028-02-29', age: 4, days_until: 90 });
  });

  it('has no age 0: a birth day gives its first birthday a year later, and a future birth has none yet', () => {
    expect(nextBirthday('2026-10-12', '2026-10-12')).toEqual({ date: '2027-10-12', age: 1, days_until: 365 });
    expect(nextBirthday('2030-01-01', '2026-10-12')).toBeNull();
  });
});

describe('birthdayOccurrences', () => {
  it('lists the birthdays in an inclusive range, with the age on each', () => {
    expect(birthdayOccurrences('1984-10-20', '2026-10-01', '2026-10-31')).toEqual([{ date: '2026-10-20', age: 42 }]);
    expect(birthdayOccurrences('1984-10-20', '2026-10-20', '2026-10-20')).toEqual([{ date: '2026-10-20', age: 42 }]);
    expect(birthdayOccurrences('1984-10-20', '2026-10-21', '2026-10-31')).toEqual([]);
  });

  it('spans years, with the leap day moved to 28 February in the years that have none', () => {
    expect(birthdayOccurrences('2024-02-29', '2025-01-01', '2028-12-31')).toEqual([
      { date: '2025-02-28', age: 1 },
      { date: '2026-02-28', age: 2 },
      { date: '2027-02-28', age: 3 },
      { date: '2028-02-29', age: 4 },
    ]);
  });

  it('never gives the birth year itself', () => {
    expect(birthdayOccurrences('2025-04-25', '2025-01-01', '2025-12-31')).toEqual([]);
  });
});

describe('daysBetween', () => {
  it('counts whole days across months and years', () => {
    expect(daysBetween('2026-10-12', '2026-10-12')).toBe(0);
    expect(daysBetween('2026-10-12', '2026-10-20')).toBe(8);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
  });
});

describe('upcomingBirthdays (Today: today and the next 7 days)', () => {
  const m = (id: string, name: string, birthday?: string): Member => ({ id, name, color: '#123456', ...(birthday ? { birthday } : {}) }) as Member;

  it('lists those within the window, soonest first, ties in household order, without the rest', () => {
    const h = house([
      m('ann', 'Ann', '1980-10-14'), // 2 days
      m('ben', 'Ben', '2019-10-12'), // today
      m('cy', 'Cy', '2020-10-20'), // 8 days: out
      m('dee', 'Dee'), // no birthday
      m('eli', 'Eli', '2016-10-14'), // 2 days, after Ann
      m('fay', 'Fay', '2010-10-19'), // 7 days: in
    ]);
    expect(upcomingBirthdays(h, '2026-10-12', 7)).toEqual([
      { member_id: 'ben', name: 'Ben', color: '#123456', date: '2026-10-12', days_until: 0, age: 7 },
      { member_id: 'ann', name: 'Ann', color: '#123456', date: '2026-10-14', days_until: 2, age: 46 },
      { member_id: 'eli', name: 'Eli', color: '#123456', date: '2026-10-14', days_until: 2, age: 10 },
      { member_id: 'fay', name: 'Fay', color: '#123456', date: '2026-10-19', days_until: 7, age: 16 },
    ]);
  });

  it('is empty for a household with no birthdays', () => {
    expect(upcomingBirthdays(house([m('ann', 'Ann')]), '2026-10-12', 7)).toEqual([]);
  });
});

describe('birthdayEvents (calendar and Today)', () => {
  const ben: Member = { id: 'ben', name: 'Ben', color: '#123456', birthday: '2024-02-29' } as Member;
  const ann: Member = { id: 'ann', name: 'Ann', color: '#ABCDEF' } as Member;

  it('makes one all-day event per birthday in range, on the day, with its member and age', () => {
    const [ev] = birthdayEvents(house([ann, ben]), '2026-02-28', '2026-02-28');
    expect(ev).toEqual({
      id: 'birthday:ben:2026',
      calendar_id: 'birthdays',
      title: "Ben's birthday",
      start: '2026-02-28',
      end: '2026-03-01',
      all_day: true,
      member_ids: ['ben'],
      kind: 'birthday',
      age: 2,
      members: [{ id: 'ben', name: 'Ben', color: '#123456' }],
    });
  });

  it('gives nothing for a member without a birthday, and nothing outside the range', () => {
    expect(birthdayEvents(house([ann]), '2026-01-01', '2026-12-31')).toEqual([]);
    expect(birthdayEvents(house([ben]), '2026-03-01', '2026-03-31')).toEqual([]);
  });

  it('is in date order across members', () => {
    const cy: Member = { id: 'cy', name: 'Cy', color: '#654321', birthday: '1990-10-13' } as Member;
    expect(birthdayEvents(house([ben, cy]), '2026-10-01', '2026-10-31').map((e) => e.start)).toEqual(['2026-10-13']);
    expect(birthdayEvents(house([ann, cy, ben]), '2026-02-01', '2026-10-31').map((e) => e.id)).toEqual(['birthday:ben:2026', 'birthday:cy:2026']);
  });
});
