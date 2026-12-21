import { and, eq } from 'drizzle-orm';
import type { CalendarEvent, CreateEventRequest, EventScope, HouseholdConfig, PatchEventRequest } from '@fd/shared';
import { attribute, calendarMemberIds, calendarSet, sameMembers, writeCalendar, type CalendarSet } from '../calendar/calendars.ts';
import { decodeEventId, eventMaster } from '../calendar/ids.ts';
import { mergeSourced, publish, type Sourced } from '../calendar/model.ts';
import { occurrencesOf } from '../calendar/recur.ts';
import type { Db } from '../db/index.ts';
import { mockCalendarEvents as t } from '../db/schema.ts';
import { addDays, startOfDay } from '../lib/time.ts';
import type { CalendarProvider, CalendarRange, Clock, MealEventMark } from './types.ts';

type Row = typeof t.$inferSelect;

/** A row as a sourced event. Rows keep every calendar they were written to, so the mock reads them all. */
const toSourced = (r: Row, c: CalendarSet): Sourced => ({
  calendarId: r.calendar_id,
  ical: null,
  event: {
    id: r.id, calendar_id: r.calendar_id, title: r.title, start: r.start, end: r.end, all_day: r.all_day,
    member_ids: attribute(c, r.calendar_id, r.member_ids), location: r.location, notes: r.notes, rrule: r.rrule, created_by: r.created_by,
    // a meal event (meal_key set by the meal sync) is the family's and carries its colour, as in Google
    ...(r.meal_key ? { kind: 'meal' as const, color: r.color_id ?? undefined } : {}),
  },
});

function bounds(e: { start: string; end: string; all_day: boolean }, tz: string): [number, number] {
  return e.all_day ? [startOfDay(e.start.slice(0, 10), tz), startOfDay(e.end.slice(0, 10), tz)] : [Date.parse(e.start), Date.parse(e.end)];
}

/**
 * Mock calendar in local D1 (table mock_calendar_events). Seeded from fixtures/calendar.json. Each row sits in a
 * calendar id, as a Google event does: writes route through writeCalendar and a members change moves the row, so
 * the mock behaves like the real provider. Rows are read whatever their calendar, so a dev household file with other
 * calendar ids still shows the fixture events (their members come from their tags).
 */
export class MockCalendarProvider implements CalendarProvider {
  private cals: CalendarSet;

  constructor(
    private db: Db,
    private clock: Clock,
    private household: HouseholdConfig,
  ) {
    this.cals = calendarSet(household);
  }

  async listRange(from: string, to: string): Promise<CalendarRange> {
    const tz = this.clock.timezone;
    const lo = startOfDay(from, tz);
    const hi = startOfDay(addDays(to, 1), tz);
    const out: Sourced[] = [];
    for (const r of await this.db.select().from(t).all()) {
      const s = toSourced(r, this.cals);
      if (!r.rrule) {
        const [b, e] = bounds(s.event, tz);
        if (b < hi && Math.max(e, b + 1) > lo) out.push(s);
        continue;
      }
      out.push(...this.expand(s, lo, hi));
    }
    return { events: mergeSourced(out, this.cals.family), warnings: [], cached_at: this.clock.now() };
  }

  /** Expands a recurring master (calendar/recur.ts: DST-correct wall-clock times), returns occurrences overlapping [lo, hi). */
  private expand(s: Sourced, lo: number, hi: number): Sourced[] {
    const ev = s.event;
    const series = { start: ev.start, end: ev.end, all_day: ev.all_day, rrule: ev.rrule!.replace(/^RRULE:/, ''), exdates: [] };
    return occurrencesOf(series, lo, hi, this.clock.timezone).map((occ) => ({
      ...s,
      event: { ...ev, id: `${ev.id}@${occ.day}`, series_id: ev.id, start: occ.start, end: occ.end },
    }));
  }

  /** The members who can be put on an event: the ones with a calendar (every event lands on one). */
  async bookable(): Promise<string[]> {
    return calendarMemberIds(this.household);
  }

  /** The row a client id names, in the calendar the id names. */
  private async rowOf(id: string): Promise<Row | undefined> {
    const ref = decodeEventId(id);
    if (!ref) return undefined;
    return this.db.select().from(t).where(and(eq(t.id, eventMaster(ref.eventId)), eq(t.calendar_id, ref.calendarId))).get();
  }

  async get(id: string): Promise<CalendarEvent | null> {
    const r = await this.rowOf(id);
    return r ? publish(toSourced(r, this.cals)) : null;
  }

  async create(input: CreateEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const row: Row = {
      id: `ev-${crypto.randomUUID().slice(0, 8)}`,
      calendar_id: writeCalendar(this.cals, input.member_ids),
      title: input.title,
      start: input.start,
      end: input.end,
      all_day: input.all_day,
      member_ids: input.member_ids,
      location: input.location ?? null,
      notes: input.notes ?? null,
      rrule: input.rrule ?? null,
      created_by: input.added_by ?? null,
      updated_at: this.clock.now(),
      color_id: mark?.colorId ?? null,
      meal_key: mark?.key ?? null,
    };
    await this.db.insert(t).values(row);
    return publish(toSourced(row, this.cals));
  }

  /**
   * The mock treats scope this/following as "all" for recurring events (TODO calendar agent). A members change moves
   * the row to the calendar writeCalendar picks, as Google's events.move does.
   */
  async update(id: string, patch: PatchEventRequest, _scope?: EventScope, _date?: string, mark?: MealEventMark): Promise<CalendarEvent | null> {
    const cur = await this.rowOf(id);
    if (!cur) return null;
    const before = attribute(this.cals, cur.calendar_id, cur.member_ids);
    const moves = patch.member_ids !== undefined && !sameMembers(patch.member_ids, before);
    const set: Partial<Row> = { updated_at: this.clock.now(), calendar_id: moves ? writeCalendar(this.cals, patch.member_ids!) : cur.calendar_id };
    for (const k of ['title', 'start', 'end', 'all_day', 'member_ids', 'location', 'notes', 'rrule'] as const) {
      if (patch[k] !== undefined) (set as Record<string, unknown>)[k] = patch[k];
    }
    if (mark) {
      set.color_id = mark.colorId;
      set.meal_key = mark.key;
    }
    const res = await this.db.update(t).set(set).where(eq(t.id, cur.id)).returning().get();
    return res ? publish(toSourced(res, this.cals)) : null;
  }

  async remove(id: string, _scope?: EventScope, _date?: string): Promise<boolean> {
    const cur = await this.rowOf(id);
    if (!cur) return false;
    const res = await this.db.delete(t).where(eq(t.id, cur.id)).returning({ id: t.id });
    return res.length > 0;
  }
}
