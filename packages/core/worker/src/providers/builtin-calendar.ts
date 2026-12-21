import { and, eq, gte, isNull, or } from 'drizzle-orm';
import type { CalendarEvent, CreateEventRequest, EventScope, PatchEventRequest } from '@fd/shared';
import { decodeEventId, eventMaster } from '../calendar/ids.ts';
import { publish } from '../calendar/model.ts';
import { dayDiff, ruleBefore, ruleFrom } from '../calendar/recur.ts';
import { eventOf, expandSeries, firstDayOf, resolveEvent, seriesOf } from '../calendar/series.ts';
import type { Db } from '../db/index.ts';
import { calendarEvents as t } from '../db/schema.ts';
import { addDays, startOfDay } from '../lib/time.ts';
import type { CalendarRange, Clock, MealEventMark } from './types.ts';

/** The calendar id of the household's own events. */
export const BUILTIN_CALENDAR = 'builtin';

/** A scope that needs the day of the occurrence (this, following on a repeat) when the id and the request name none. */
export class MissingDayError extends Error {
  constructor() {
    super('scope this and following need the occurrence day');
    this.name = 'MissingDayError';
  }
}

type Row = typeof t.$inferSelect;

/** The fields a patch can change. */
interface Fields {
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  member_ids: string[];
  location: string | null;
  notes: string | null;
}

const rowFields = (r: Row): Fields => ({
  title: r.title,
  start: r.start,
  end: r.end,
  all_day: r.all_day,
  member_ids: r.member_ids,
  location: r.location,
  notes: r.notes,
});

/** The fields of an event as the provider returns it (an optional location or notes reads as none). */
const fieldsOf = (e: CalendarEvent): Fields => ({
  title: e.title,
  start: e.start,
  end: e.end,
  all_day: e.all_day,
  member_ids: e.member_ids,
  location: e.location ?? null,
  notes: e.notes ?? null,
});

/** The current fields with the patch's changes; a field the patch leaves out keeps its value. */
function mergeFields(cur: Fields, patch: PatchEventRequest): Fields {
  return {
    title: patch.title ?? cur.title,
    start: patch.start ?? cur.start,
    end: patch.end ?? cur.end,
    all_day: patch.all_day ?? cur.all_day,
    member_ids: patch.member_ids ?? cur.member_ids,
    location: patch.location !== undefined ? patch.location || null : cur.location,
    notes: patch.notes !== undefined ? patch.notes || null : cur.notes,
  };
}

const markFields = (mark?: MealEventMark) => (mark ? { color_id: mark.colorId, meal_key: mark.key } : {});
const uuid8 = () => crypto.randomUUID().slice(0, 8);

/** The day part of an occurrence id ('<series>@<day>'), or null for an id without one. */
const occurrenceDay = (eventId: string): string | null => {
  const at = eventId.indexOf('@');
  return at === -1 ? null : eventId.slice(at + 1);
};

/** The event as the calendar publishes it: its id encoded with the built-in calendar, its source named. */
const pub = (event: CalendarEvent): CalendarEvent => ({ ...publish({ calendarId: BUILTIN_CALENDAR, ical: null, event }), source: 'builtin' });

/**
 * The household's own calendar (calendar id `builtin`, table calendar_events): events the app keeps, with no Google needed.
 * Repeats are edited by scope, in the rule's wall-clock time (calendar/recur.ts, DST-correct):
 *  - this: one occurrence. Its day is taken out of the series, and the edited occurrence lives on as an override row.
 *  - following: the series stops the day before, and a new series starts at the occurrence with the patch. Exceptions
 *    from that day on move with it. Following the first occurrence is the whole series.
 *  - all: the series itself. Moving its start moves its exceptions by the same days.
 * Removals follow the same scopes. A rule the patch sets on a single event makes it a series.
 */
export class BuiltinCalendarProvider {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  private get tz(): string {
    return this.clock.timezone;
  }

  private rows(): Promise<Row[]> {
    return this.db.select().from(t).where(eq(t.calendar_id, BUILTIN_CALENDAR)).all();
  }

  /** A series' master and its overrides, or a single event alone. */
  private seriesRows(masterId: string): Promise<Row[]> {
    return this.db
      .select()
      .from(t)
      .where(and(eq(t.calendar_id, BUILTIN_CALENDAR), or(eq(t.id, masterId), eq(t.series_id, masterId))))
      .all();
  }

  /** A stored event (a single event or a series master) by its raw id; an override is not addressable by its own id. */
  private master(id: string): Promise<Row | undefined> {
    return this.db
      .select()
      .from(t)
      .where(and(eq(t.id, id), eq(t.calendar_id, BUILTIN_CALENDAR), isNull(t.series_id)))
      .get();
  }

  async listRange(from: string, to: string): Promise<CalendarRange> {
    const lo = startOfDay(from, this.tz);
    const hi = startOfDay(addDays(to, 1), this.tz);
    const events = expandSeries(await this.rows(), lo, hi, this.tz).map(pub);
    return { events, warnings: [], cached_at: this.clock.now() };
  }

  /** The event a client id names: the stored event, or one occurrence of a repeat (`<series>@<day>`). */
  async get(id: string): Promise<CalendarEvent | null> {
    const ref = decodeEventId(id);
    if (!ref || ref.calendarId !== BUILTIN_CALENDAR) return null;
    const event = resolveEvent(await this.seriesRows(eventMaster(ref.eventId)), ref.eventId, this.tz);
    return event ? pub(event) : null;
  }

  async create(input: CreateEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const row: Row = {
      id: `ev-${uuid8()}`,
      calendar_id: BUILTIN_CALENDAR,
      title: input.title,
      start: input.start,
      end: input.end,
      all_day: input.all_day,
      member_ids: input.member_ids,
      location: input.location || null,
      notes: input.notes || null,
      rrule: input.rrule || null,
      exdates: [],
      series_id: null,
      original_date: null,
      created_by: input.added_by ?? null,
      updated_at: this.clock.now(),
      color_id: mark?.colorId ?? null,
      meal_key: mark?.key ?? null,
    };
    await this.db.insert(t).values(row);
    return pub(eventOf(row));
  }

  /** Changes an event by scope (the default is all). Null when the event or the occurrence does not exist. */
  async update(id: string, patch: PatchEventRequest, scope?: EventScope, date?: string, mark?: MealEventMark): Promise<CalendarEvent | null> {
    const ref = decodeEventId(id);
    if (!ref || ref.calendarId !== BUILTIN_CALENDAR) return null;
    const master = await this.master(eventMaster(ref.eventId));
    if (!master) return null;
    if (!master.rrule) return this.updateSingle(master, patch, mark);
    const how = scope ?? 'all';
    if (how === 'all') return this.updateSeries(master, patch, mark);
    const day = occurrenceDay(ref.eventId) ?? date ?? null;
    if (!day) throw new MissingDayError();
    return how === 'this' ? this.updateThis(master, day, patch, mark) : this.updateFollowing(master, day, patch, mark);
  }

  private async updateSingle(row: Row, patch: PatchEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const set: Partial<Row> = {
      ...mergeFields(rowFields(row), patch),
      updated_at: this.clock.now(),
      ...(patch.rrule !== undefined ? { rrule: patch.rrule || null, exdates: [] } : {}),
      ...markFields(mark),
    };
    await this.db.update(t).set(set).where(eq(t.id, row.id));
    return pub(eventOf({ ...row, ...set }));
  }

  /** The whole series: its fields, rule and start. Moving the start moves the exceptions by the same days. */
  private async updateSeries(master: Row, patch: PatchEventRequest, mark?: MealEventMark): Promise<CalendarEvent> {
    const now = this.clock.now();
    const next = mergeFields(rowFields(master), patch);
    const rrule = patch.rrule !== undefined ? patch.rrule || null : master.rrule;
    if (!rrule) {
      // a repeat made single: its exceptions have nothing to belong to
      await this.db.delete(t).where(eq(t.series_id, master.id));
      const set: Partial<Row> = { ...next, rrule: null, exdates: [], updated_at: now, ...markFields(mark) };
      await this.db.update(t).set(set).where(eq(t.id, master.id));
      return pub(eventOf({ ...master, ...set }));
    }
    const delta = dayDiff(firstDayOf(master, this.tz), firstDayOf(next, this.tz));
    const exdates = master.exdates.map((d) => addDays(d, delta));
    const set: Partial<Row> = { ...next, rrule, exdates, updated_at: now, ...markFields(mark) };
    await this.db.update(t).set(set).where(eq(t.id, master.id));
    if (delta !== 0) {
      const overrides = await this.db.select().from(t).where(eq(t.series_id, master.id)).all();
      for (const o of overrides) {
        if (o.original_date) await this.db.update(t).set({ original_date: addDays(o.original_date, delta) }).where(eq(t.id, o.id));
      }
    }
    return pub(eventOf({ ...master, ...set }));
  }

  /** One occurrence: its override takes the patch, and its day is taken out of the series. */
  private async updateThis(master: Row, day: string, patch: PatchEventRequest, mark?: MealEventMark): Promise<CalendarEvent | null> {
    const rows = await this.seriesRows(master.id);
    const current = resolveEvent(rows, `${master.id}@${day}`, this.tz);
    if (!current) return null;
    const values = { ...mergeFields(fieldsOf(current), patch), updated_at: this.clock.now(), ...markFields(mark) };
    const ov = rows.find((r) => r.series_id === master.id && r.original_date === day);
    if (ov) {
      await this.db.update(t).set(values).where(eq(t.id, ov.id));
    } else {
      await this.db.insert(t).values({
        id: `ov-${uuid8()}`,
        calendar_id: BUILTIN_CALENDAR,
        ...values,
        rrule: null,
        exdates: [],
        series_id: master.id,
        original_date: day,
        created_by: master.created_by,
        color_id: master.color_id,
        meal_key: master.meal_key,
      });
    }
    if (!master.exdates.includes(day)) {
      await this.db
        .update(t)
        .set({ exdates: [...master.exdates, day].sort() })
        .where(eq(t.id, master.id));
    }
    const saved = resolveEvent(await this.seriesRows(master.id), `${master.id}@${day}`, this.tz);
    return saved ? pub(saved) : null;
  }

  /** The occurrence and the ones after it: the series stops the day before, and a new series carries on from the occurrence. */
  private async updateFollowing(master: Row, day: string, patch: PatchEventRequest, mark?: MealEventMark): Promise<CalendarEvent | null> {
    if (day === firstDayOf(master, this.tz)) return this.updateSeries(master, patch, mark);
    const rows = await this.seriesRows(master.id);
    const current = resolveEvent(rows, `${master.id}@${day}`, this.tz);
    if (!current) return null;
    const now = this.clock.now();
    const next = mergeFields(fieldsOf(current), patch);
    const delta = dayDiff(day, firstDayOf(next, this.tz));
    const series = seriesOf(master);
    const newRule = patch.rrule !== undefined ? patch.rrule || null : ruleFrom(series, day);
    const newId = `ev-${uuid8()}`;
    // the old series stops before the day; its exceptions before the day stay with it
    await this.db
      .update(t)
      .set({ rrule: ruleBefore(series, day), exdates: master.exdates.filter((d) => d < day), updated_at: now })
      .where(eq(t.id, master.id));
    await this.db.insert(t).values({
      id: newId,
      calendar_id: BUILTIN_CALENDAR,
      ...next,
      rrule: newRule,
      exdates: newRule ? master.exdates.filter((d) => d >= day).map((d) => addDays(d, delta)) : [],
      series_id: null,
      original_date: null,
      created_by: master.created_by,
      updated_at: now,
      color_id: mark?.colorId ?? master.color_id,
      meal_key: mark?.key ?? master.meal_key,
    });
    // exceptions from the day on are the new series' (shifted with its start); a series that stopped repeating has none
    for (const o of rows) {
      if (o.series_id !== master.id || !o.original_date || o.original_date < day) continue;
      if (newRule) {
        await this.db.update(t).set({ series_id: newId, original_date: addDays(o.original_date, delta), updated_at: now }).where(eq(t.id, o.id));
      } else {
        await this.db.delete(t).where(eq(t.id, o.id));
      }
    }
    const saved = await this.db.select().from(t).where(eq(t.id, newId)).get();
    return saved ? pub(eventOf(saved)) : null;
  }

  /** Removes an event by scope (the default is all). False when the event or the occurrence does not exist. */
  async remove(id: string, scope?: EventScope, date?: string): Promise<boolean> {
    const ref = decodeEventId(id);
    if (!ref || ref.calendarId !== BUILTIN_CALENDAR) return false;
    const master = await this.master(eventMaster(ref.eventId));
    if (!master) return false;
    const how = scope ?? 'all';
    if (!master.rrule || how === 'all') {
      await this.db.delete(t).where(or(eq(t.id, master.id), eq(t.series_id, master.id)));
      return true;
    }
    const day = occurrenceDay(ref.eventId) ?? date ?? null;
    if (!day) throw new MissingDayError();
    const rows = await this.seriesRows(master.id);
    if (!resolveEvent(rows, `${master.id}@${day}`, this.tz)) return false;
    if (how === 'this') {
      await this.db.delete(t).where(and(eq(t.series_id, master.id), eq(t.original_date, day)));
      if (!master.exdates.includes(day)) {
        await this.db
          .update(t)
          .set({ exdates: [...master.exdates, day].sort() })
          .where(eq(t.id, master.id));
      }
      return true;
    }
    if (day === firstDayOf(master, this.tz)) {
      await this.db.delete(t).where(or(eq(t.id, master.id), eq(t.series_id, master.id)));
      return true;
    }
    // following: the series stops the day before, and the exceptions from the day on go with the removed occurrences
    await this.db
      .update(t)
      .set({ rrule: ruleBefore(seriesOf(master), day), exdates: master.exdates.filter((d) => d < day), updated_at: this.clock.now() })
      .where(eq(t.id, master.id));
    await this.db.delete(t).where(and(eq(t.series_id, master.id), gte(t.original_date, day)));
    return true;
  }
}
