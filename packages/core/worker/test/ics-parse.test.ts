import { describe, expect, it } from 'vitest';
import { expandSeries, type SeriesRow } from '../src/calendar/series.ts';
import { MAX_FEED_EVENTS, parseFeed, unfold, unescapeText, zoneOf } from '../src/calendar/ics.ts';
import { addDays, startOfDay } from '../src/lib/time.ts';

const TZ = 'America/Toronto';

/** Every event a feed's rows show over [from, to] (inclusive days), in the house zone. */
function shown(rows: SeriesRow[], from: string, to: string) {
  const lo = startOfDay(from, TZ);
  const hi = startOfDay(addDays(to, 1), TZ);
  return expandSeries(rows, lo, hi, TZ).sort((a, b) => a.start.localeCompare(b.start));
}

/** The Google-style feed: a weekly series with an excluded day, one moved occurrence, and a cancelled one-off. Fictional. */
const GOOGLE_STYLE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Example//Family//EN',
  'X-WR-CALNAME:Morgan calendar',
  'BEGIN:VEVENT',
  'UID:swim-001@example.com',
  'DTSTART;TZID=America/Toronto:20260302T170000',
  'DTEND;TZID=America/Toronto:20260302T180000',
  'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20260330T235959Z',
  'EXDATE;TZID=America/Toronto:20260309T170000',
  'SUMMARY:Swim lessons',
  'LOCATION:Community centre\\, pool',
  'DESCRIPTION:Bring a towel\\nand goggles',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:swim-001@example.com',
  'RECURRENCE-ID;TZID=America/Toronto:20260316T170000',
  'DTSTART;TZID=America/Toronto:20260316T183000',
  'DTEND;TZID=America/Toronto:20260316T193000',
  'SUMMARY:Swim lessons (later)',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:gone@example.com',
  'DTSTART:20260305T120000Z',
  'DTEND:20260305T130000Z',
  'STATUS:CANCELLED',
  'SUMMARY:Cancelled thing',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('ICS reader: Google-style feeds', () => {
  it('expands a weekly series with its exclusion and its moved occurrence', async () => {
    const feed = await parseFeed(GOOGLE_STYLE, TZ);
    expect(feed).not.toBeNull();
    expect(feed!.truncated).toBe(false);
    expect(feed!.skipped).toBe(0);
    const events = shown(feed!.rows as SeriesRow[], '2026-03-01', '2026-03-31');
    const titles = events.map((e) => `${e.start.slice(0, 16)} ${e.title}`);
    expect(titles).toEqual([
      '2026-03-02T17:00 Swim lessons',
      '2026-03-16T18:30 Swim lessons (later)',
      '2026-03-23T17:00 Swim lessons',
      '2026-03-30T17:00 Swim lessons',
    ]);
  });

  it('keeps the wall clock across the daylight saving change', async () => {
    const feed = await parseFeed(GOOGLE_STYLE, TZ);
    const events = shown(feed!.rows as SeriesRow[], '2026-03-01', '2026-03-31');
    expect(events[0]!.start).toBe('2026-03-02T17:00:00-05:00');
    expect(events[2]!.start).toBe('2026-03-23T17:00:00-04:00');
  });

  it('drops a cancelled one-off, and reads the location and notes with their escapes', async () => {
    const feed = await parseFeed(GOOGLE_STYLE, TZ);
    expect(feed!.rows.some((r) => r.title === 'Cancelled thing')).toBe(false);
    const first = shown(feed!.rows as SeriesRow[], '2026-03-02', '2026-03-02')[0]!;
    expect(first.location).toBe('Community centre, pool');
    expect(first.notes).toBe('Bring a towel\nand goggles');
  });

  it('gives the same id to the same UID every time, and a safe one', async () => {
    const a = await parseFeed(GOOGLE_STYLE, TZ);
    const b = await parseFeed(GOOGLE_STYLE, TZ);
    expect(a!.rows.map((r) => r.id)).toEqual(b!.rows.map((r) => r.id));
    for (const r of a!.rows) expect(r.id).toMatch(/^f[A-Za-z0-9_-]+(@\d{4}-\d{2}-\d{2})?$/);
  });
});

describe('ICS reader: Outlook-style feeds with Windows zone names', () => {
  const OUTLOOK = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:dentist-77@example.org',
    'DTSTART;TZID=Eastern Standard Time:20260304T093000',
    'DTEND;TZID=Eastern Standard Time:20260304T100000',
    'SUMMARY:Dentist\\, Dr. Lee',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:school-trip@example.org',
    'DTSTART;TZID=W. Europe Standard Time:20260320T080000',
    'DURATION:PT2H',
    'SUMMARY:Field trip',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:holiday@example.org',
    'DTSTART;VALUE=DATE:20260316',
    'DTEND;VALUE=DATE:20260318',
    'SUMMARY:Spring break',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');

  it('maps Windows zone names, takes DURATION, and reads all-day dates with an exclusive end', async () => {
    const feed = await parseFeed(OUTLOOK, TZ);
    const events = shown(feed!.rows as SeriesRow[], '2026-03-01', '2026-03-31');
    const byTitle = Object.fromEntries(events.map((e) => [e.title, e]));
    expect(byTitle['Dentist, Dr. Lee']!.start).toBe('2026-03-04T09:30:00-05:00');
    expect(byTitle['Dentist, Dr. Lee']!.end).toBe('2026-03-04T10:00:00-05:00');
    // 08:00 in Berlin (+01:00) is 07:00 UTC, which is 03:00 in Toronto after the March change
    expect(byTitle['Field trip']!.start).toBe('2026-03-20T03:00:00-04:00');
    expect(byTitle['Field trip']!.end).toBe('2026-03-20T05:00:00-04:00');
    expect(byTitle['Spring break']).toMatchObject({ all_day: true, start: '2026-03-16', end: '2026-03-18' });
  });

  it('maps the zone names that are not IANA names', () => {
    expect(zoneOf('Eastern Standard Time', TZ)).toBe('America/New_York');
    expect(zoneOf('W. Europe Standard Time', TZ)).toBe('Europe/Berlin');
    expect(zoneOf('Mars/Olympus', TZ)).toBe(TZ);
    expect(zoneOf(undefined, TZ)).toBe(TZ);
  });
});

describe('ICS reader: Apple-style feeds', () => {
  const APPLE = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Example//Apple style//EN',
    'BEGIN:VEVENT',
    'UID:yoga-9@example.net',
    'DTSTART:20260305T120000Z',
    'DTEND:20260305T130000Z',
    'RRULE:FREQ=DAILY;COUNT=3',
    'SUMMARY:Lunch with the\\, team',
    'DESCRIPTION:Line one\\nline',
    ' two continues here',
    'BEGIN:VALARM',
    'TRIGGER:-PT15M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Alarm text must not appear',
    'END:VALARM',
    'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  it('unfolds lines, unescapes text, counts a COUNT rule, and reads a UTC start in the house zone', async () => {
    const feed = await parseFeed(APPLE, TZ);
    const events = shown(feed!.rows as SeriesRow[], '2026-03-01', '2026-03-31');
    expect(events.map((e) => e.start)).toEqual(['2026-03-05T07:00:00-05:00', '2026-03-06T07:00:00-05:00', '2026-03-07T07:00:00-05:00']);
    expect(events[0]!.title).toBe('Lunch with the, team');
    expect(events[0]!.notes).toContain('two continues here');
    expect(events[0]!.notes).not.toContain('Alarm text');
  });

  it('unfolds and unescapes on their own', () => {
    expect(unfold('A:one\r\n two\r\n\tthree')).toEqual(['A:onetwothree']);
    expect(unescapeText('a\\,b\\;c\\\\d\\ne')).toBe('a,b;c\\d\ne');
  });
});

describe('ICS reader: what it refuses or skips', () => {
  it('is not a calendar when there is no VCALENDAR', async () => {
    expect(await parseFeed('hello world', TZ)).toBeNull();
    expect(await parseFeed('<html><body>Sign in</body></html>', TZ)).toBeNull();
  });

  it('skips a malformed event and keeps the rest of the feed', async () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:broken@example.com',
      'DTSTART:not-a-date',
      'SUMMARY:Broken',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:fine@example.com',
      'DTSTART:20260310T090000Z',
      'DTEND:20260310T100000Z',
      'SUMMARY:Fine',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');
    const feed = await parseFeed(text, TZ);
    expect(feed!.skipped).toBe(1);
    expect(feed!.rows.map((r) => r.title)).toEqual(['Fine']);
  });

  it('skips a repeat too fine to expand (SECONDLY)', async () => {
    const text = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:ticks@example.com', 'DTSTART:20260310T090000Z', 'RRULE:FREQ=SECONDLY', 'SUMMARY:Ticks', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
    const feed = await parseFeed(text, TZ);
    expect(feed!.skipped).toBe(1);
    expect(feed!.rows).toEqual([]);
  });

  it('keeps the first MAX_FEED_EVENTS events and says the feed was cut', async () => {
    const lines = ['BEGIN:VCALENDAR'];
    for (let i = 0; i <= MAX_FEED_EVENTS; i++) {
      lines.push('BEGIN:VEVENT', `UID:e${i}@example.com`, 'DTSTART:20260310T090000Z', 'DTEND:20260310T100000Z', `SUMMARY:Event ${i}`, 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    const feed = await parseFeed(lines.join('\n'), TZ);
    expect(feed!.truncated).toBe(true);
    expect(feed!.rows).toHaveLength(MAX_FEED_EVENTS);
  }, 60_000);
});
