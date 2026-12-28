// The demo household's content, all fictional: the example household and the sample fixtures, moved in time so that today, this
// week and dinner look current in the visitor's time zone. Worker only (never in the browser bundle). No photos.
import example from '../../../../../household.example.json';
import calendar from '../../../../../fixtures/calendar.json';
import chores from '../../../../../fixtures/chores.json';
import listsFixture from '../../../../../fixtures/lists.json';
import meals from '../../../../../fixtures/meals.json';
import pantry from '../../../../../fixtures/pantry.json';
import recipesFixture from '../../../../../fixtures/recipes.json';
import { SELF_ENTITLEMENTS } from '../entitlements/plan.ts';
import * as s from '../db/schema.ts';
import type { SyncDb } from '../household/db.ts';
import { householdSql, type HouseholdFile } from '../household/file.ts';
import { BUILTIN_CALENDAR } from '../providers/builtin-calendar.ts';
import { addDays, dayOf, toIsoWithOffset, weekStart, zonedToInstant } from '../lib/time.ts';

/** The day the fixtures call today, a Monday. */
const FIXTURE_TODAY = '2026-10-12';
const DAY = 86_400_000;
/** Fixture rows that only make sense at one time of year. */
const SEASONAL = /thanksgiving|halloween|apple picking|pumpkin|rake /i;

const NOTES = [
  { title: 'Wi-Fi for guests', body: 'Network: MapleGuest\nPassword: pancakes-on-sunday', color: null, pinned: true },
  { title: 'Babysitter', body: 'Bedtime is 8. Felix gets two books.\nSnacks are in the blue bin.', color: null, pinned: false },
  { title: 'Weekend ideas', body: 'Farmers market\nBike the river trail\nBoard game night', color: null, pinned: false },
];

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** The statements for settings and members: the example household in the visitor's zone (household/file.ts). */
export function demoHouseholdSql(timezone: string, now: number): string[] {
  // the example's calendar ids are the local mock's; a demo's events are all on the built-in calendar
  const { calendar: _family, members, ...rest } = example as HouseholdFile;
  const file = { ...rest, timezone, members: members.map(({ calendar: _own, ...member }) => member) };
  return householdSql(file, { at: now, by: 'demo', log: false });
}

export const DEMO_MEMBER = (example as HouseholdFile).members.find((m) => !m.kid && m.email)!;

/** Inserts everything but the settings and members. Call inside the transaction that runs demoHouseholdSql. */
export function writeDemoContent(db: SyncDb, timezone: string, now: number): void {
  const today = dayOf(now, timezone);
  // whole weeks keep weekdays (events, repeats, dinners); days put "today's" one-offs and history on today
  const weeks = daysBetween(FIXTURE_TODAY, weekStart(today));
  const days = daysBetween(FIXTURE_TODAY, today);
  const byWeek = (day: string) => addDays(day, weeks);
  const byDay = (day: string) => addDays(day, days);
  /** A past instant of the fixtures, moved with the days; never in the future. */
  const past = (iso: string) => Math.min(now, Date.parse(iso) + days * DAY);
  /** An event start or end, moved by weeks at the same wall-clock time. */
  const moved = (at: string) =>
    at.length === 10
      ? byWeek(at)
      : toIsoWithOffset(zonedToInstant(byWeek(at.slice(0, 10)), Number(at.slice(11, 13)), Number(at.slice(14, 16)), timezone), timezone);

  // one row per statement: a Durable Object's SQLite caps the bound values of one statement
  for (const e of calendar.events) {
    if (SEASONAL.test(e.title)) continue;
    db.insert(s.calendarEvents).values({ ...e, calendar_id: BUILTIN_CALENDAR, start: moved(e.start), end: moved(e.end), updated_at: now }).run();
  }

  for (const c of chores.chores) {
    const chore = c as Omit<typeof s.chores.$inferInsert, 'archived_at'> & { start_date: string };
    db.insert(s.chores).values({ ...chore, start_date: chore.rrule ? byWeek(chore.start_date) : byDay(chore.start_date) }).run();
  }
  for (const row of chores.chore_profiles) db.insert(s.choreProfiles).values(row).run();
  for (const x of chores.exceptions) {
    const row = x as typeof s.exceptions.$inferInsert;
    db.insert(s.exceptions).values({ ...row, date: byWeek(row.date), moved_to: row.moved_to ? byWeek(row.moved_to) : null }).run();
  }
  for (const c of chores.completions) db.insert(s.completions).values({ ...c, date: byDay(c.date), completed_at: past(c.completed_at) }).run();
  for (const x of chores.star_ledger) {
    const row = x as Omit<typeof s.starLedger.$inferInsert, 'at'> & { at: string };
    db.insert(s.starLedger).values({ ...row, at: past(row.at) }).run();
  }
  for (const row of chores.rewards) db.insert(s.rewards).values(row).run();
  for (const row of chores.reward_profiles) db.insert(s.rewardProfiles).values(row).run();

  for (const l of listsFixture.lists) {
    db.insert(s.lists).values({ ...(l as typeof s.lists.$inferInsert), created_at: now }).run();
  }
  for (const i of listsFixture.items) {
    if (SEASONAL.test(i.title)) continue;
    db.insert(s.listItems).values({ ...i, due: i.due ? byDay(i.due) : null, created_at: now, updated_at: now }).run();
  }

  for (const r of recipesFixture.recipes) {
    const recipe = r as Omit<typeof s.recipes.$inferInsert, 'created_at' | 'updated_at'> & { created_at: string; updated_at: string };
    db.insert(s.recipes).values({ ...recipe, photo_key: null, created_at: past(recipe.created_at), updated_at: past(recipe.updated_at) }).run();
  }
  for (const row of recipesFixture.ingredients) db.insert(s.ingredients).values(row).run();
  for (const row of recipesFixture.steps) db.insert(s.steps).values(row).run();
  for (const m of meals.meal_entries) {
    const entry = m as Omit<typeof s.mealEntries.$inferInsert, 'cooked_at'> & { cooked_at: string | null };
    db.insert(s.mealEntries)
      .values({
        ...entry,
        date: byWeek(entry.date),
        free_text: entry.free_text && SEASONAL.test(entry.free_text) ? 'Family dinner' : entry.free_text,
        cooked_at: entry.cooked_at ? Math.min(now, Date.parse(entry.cooked_at) + weeks * DAY) : null,
      })
      .run();
  }
  for (const p of pantry.pantry_staples) db.insert(s.pantryStaples).values({ item: p.item.trim().toLowerCase() }).onConflictDoNothing().run();

  NOTES.forEach((note, i) => {
    db.insert(s.notes)
      .values({ ...note, id: `demo-note-${i + 1}`, position: i, created_by: DEMO_MEMBER.id, updated_by: DEMO_MEMBER.id, created_at: now, updated_at: now })
      .run();
  });

  // everything is open to play with, whatever the host's default plan is (what a demo may not do is demo/refuse.ts)
  db.insert(s.planState).values({ id: 1, entitlements: SELF_ENTITLEMENTS, updated_at: now }).run();
  db.insert(s.householdLog).values({ at: now, by: 'demo', action: 'household.create', detail: { demo: true } }).run();
}
