/**
 * The household's alarm schedule (household/schedule.ts), pure: the nightly slot is 03:00 on the household's wall clock,
 * across both Toronto changes of 2026 (spring: 02:00 becomes 03:00, so that night is 23 hours; autumn: 02:00 repeats, so
 * that night is 25 hours).
 */
import { describe, expect, it } from 'vitest';
import { FIVE_MINUTES, lastNightlySlot, nextAlarm, nextNightlySlot, nightlyDue, zonedInstant } from '../src/household/schedule.ts';

const TORONTO = 'America/Toronto';
const HOUR = 3_600_000;
const utc = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);

describe('the nightly slot is 03:00 on the wall clock', () => {
  it('is 03:00 on either side of the spring change (2026-03-08: 02:00 becomes 03:00)', () => {
    expect(zonedInstant(TORONTO, 2026, 3, 7, 3, 0)).toBe(utc(2026, 3, 7, 8)); // EST
    expect(zonedInstant(TORONTO, 2026, 3, 8, 3, 0)).toBe(utc(2026, 3, 8, 7)); // EDT
  });

  it('is 03:00 after the autumn change (2026-11-01: 02:00 repeats)', () => {
    expect(zonedInstant(TORONTO, 2026, 10, 31, 3, 0)).toBe(utc(2026, 10, 31, 7)); // EDT
    expect(zonedInstant(TORONTO, 2026, 11, 1, 3, 0)).toBe(utc(2026, 11, 1, 8)); // EST
  });

  it('the night of the spring change is 23 hours long, and the nights either side are 24', () => {
    const before = utc(2026, 3, 7, 8); // the 07th's slot, just passed
    const spring = nextNightlySlot(TORONTO, before);
    expect(spring).toBe(utc(2026, 3, 8, 7));
    expect(spring - before).toBe(23 * HOUR);
    expect(nextNightlySlot(TORONTO, spring) - spring).toBe(24 * HOUR);
  });

  it('the night of the autumn change is 25 hours long', () => {
    const slot = utc(2026, 10, 31, 7);
    expect(nextNightlySlot(TORONTO, slot)).toBe(utc(2026, 11, 1, 8));
    expect(nextNightlySlot(TORONTO, slot) - slot).toBe(25 * HOUR);
  });

  it('the last slot is today’s once it has passed, and yesterday’s before that', () => {
    expect(lastNightlySlot(TORONTO, utc(2026, 3, 8, 8))).toBe(utc(2026, 3, 8, 7)); // 04:00 EDT
    expect(lastNightlySlot(TORONTO, utc(2026, 3, 8, 6))).toBe(utc(2026, 3, 7, 8)); // 01:00 EST: today's has not come
  });
});

describe('the next alarm', () => {
  const state = (over: Partial<{ googleConnected: boolean; lastNightly: number | null }> = {}) => ({
    timezone: TORONTO,
    googleConnected: false,
    lastNightly: utc(2026, 3, 7, 8),
    ...over,
  });

  it('a nightly run that is due runs at once', () => {
    const now = utc(2026, 3, 8, 12); // the 08th's slot has passed and was not run
    expect(nightlyDue(state(), now)).toBe(true);
    expect(nextAlarm(state(), now)).toBe(now);
  });

  it('without a Google connection it waits for the next nightly slot', () => {
    expect(nextAlarm(state(), utc(2026, 3, 7, 9))).toBe(utc(2026, 3, 8, 7));
  });

  it('with a Google connection it wakes at the next five-minute mark, or at the nightly slot when that is sooner', () => {
    const connected = state({ googleConnected: true });
    expect(nextAlarm(connected, utc(2026, 3, 7, 9, 2))).toBe(utc(2026, 3, 7, 9, 5));
    expect(nextAlarm(connected, utc(2026, 3, 8, 6, 58))).toBe(utc(2026, 3, 8, 7));
    expect(FIVE_MINUTES).toBe(300_000);
  });

  it('a nightly run is due again once the next slot has passed without a recorded run', () => {
    expect(nightlyDue(state({ lastNightly: null }), utc(2026, 3, 7, 9))).toBe(true);
    expect(nightlyDue(state(), utc(2026, 3, 7, 9))).toBe(false);
    expect(nightlyDue(state(), utc(2026, 3, 8, 7, 1))).toBe(true);
  });
});
