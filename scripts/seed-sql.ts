/**
 * The local seed as data, pure (no I/O, so the test suite loads it too): the statements that load one household's fixture
 * rows into its object (one statement per exec: the object runs them one at a time), the households each entry seeds, and
 * the second family of the local cloud. scripts/seed.ts reads the fixture files and sends these statements to the object.
 */
import type {
  CalendarFixture,
  ChoresFixture,
  ListsFixture,
  MealsFixture,
  PantryFixture,
  PhotosFixture,
  RecipesFixture,
} from '../fixtures/types.ts';
import { householdSql, type HouseholdFile } from './household-sql.ts';

/** Fixed "last updated" instant for rows whose fixtures carry no timestamp: 2026-10-01 09:00 Toronto. */
export const SEED_AT = Date.parse('2026-10-01T09:00:00-04:00');
/** The fixed clock the local env runs on (Mon 2026-10-12 15:20 America/Toronto). */
export const FIXED_NOW = Date.parse('2026-10-12T15:20:00-04:00');

/** Tables the seed owns: emptied first, then loaded. The household's settings and members are the file's (householdSql). */
export const SEEDED_TABLES = [
  'members', 'household_settings',
  'mock_calendar_events', 'mock_tasks', 'mock_task_lists', 'list_meta',
  'item_links', 'list_syncs', 'list_items', 'aisle_names', 'lists', 'member_chore_links', 'chore_mirrors',
  'chore_profiles', 'exceptions', 'completions', 'star_ledger', 'reward_profiles', 'rewards', 'chores',
  'ingredients', 'steps', 'meal_entries', 'recipes', 'pantry_staples', 'photos', 'albums',
] as const;

export interface Fixtures {
  household: HouseholdFile;
  calendar: CalendarFixture;
  lists: ListsFixture;
  chores: ChoresFixture;
  recipes: RecipesFixture;
  meals: MealsFixture;
  pantry: PantryFixture;
  photos: PhotosFixture;
}

export type SqlValue = string | number | boolean | null | undefined | object;

/** The households an entry seeds: the self-hosted one, or the hosted local pair (demo, and demo2 for isolation checks). */
export type Entry = 'cloud' | 'self';
export type LocalHousehold = 'home' | 'demo' | 'demo2';

export interface SeededHousehold {
  household: LocalHousehold;
  fixtures: Fixtures;
}

// ---- pure helpers -----------------------------------------------------------------------------------

/** ISO 8601 string (with offset) to epoch milliseconds. Throws on garbage so bad fixtures fail loudly. */
export function toEpochMs(iso: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Bad timestamp in fixtures: ${iso}`);
  return ms;
}
export const toEpochMsOrNull = (iso: string | null | undefined): number | null => (iso == null ? null : toEpochMs(iso));

/** One SQL literal: strings are quoted and escaped, booleans become 0/1, objects become JSON text. */
export function sqlLiteral(v: SqlValue): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Non-finite number in fixtures: ${v}`);
    return String(v);
  }
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return `'${s.replace(/'/g, "''")}'`;
}

/** INSERT statements for a table, chunked so no statement gets near the object's statement size limit. */
export function insertSql(table: string, columns: string[], rows: SqlValue[][], chunk = 20): string[] {
  const out: string[] = [];
  const cols = columns.map((c) => `"${c}"`).join(', ');
  for (let i = 0; i < rows.length; i += chunk) {
    const values = rows
      .slice(i, i + chunk)
      .map((r) => {
        if (r.length !== columns.length) throw new Error(`${table}: row has ${r.length} values, expected ${columns.length}`);
        return `(${r.map(sqlLiteral).join(', ')})`;
      })
      .join(',\n  ');
    out.push(`INSERT INTO "${table}" (${cols}) VALUES\n  ${values};`);
  }
  return out;
}

export function deleteSql(): string[] {
  return SEEDED_TABLES.map((t) => `DELETE FROM "${t}";`);
}

/** The statements that replace one household's fixture rows: the deletes first, then every insert, in dependency order. */
export function buildSeedStatements(fx: Fixtures): string[] {
  const s: string[] = [...deleteSql()];
  const add = (table: string, columns: string[], rows: SqlValue[][]) => s.push(...insertSql(table, columns, rows));
  s.push(...householdSql(fx.household, { at: SEED_AT, by: 'seed', log: false }));

  add('mock_calendar_events', ['id', 'calendar_id', 'title', 'start', 'end', 'all_day', 'member_ids', 'location', 'notes', 'rrule', 'created_by', 'updated_at'],
    fx.calendar.events.map((e) => [e.id, e.calendar_id, e.title, e.start, e.end, e.all_day, e.member_ids, e.location, e.notes, e.rrule, e.created_by, SEED_AT]));

  // The lists are the app's own (lists, list_items): no bindings yet, so nothing syncs until someone binds one. The mock
  // Google Tasks of the primary (morgan) carry the same lists, so the first sync after a reset to an empty lists table
  // migrates them as it would the real ones.
  add('lists', ['id', 'title', 'kind', 'color', 'emoji', 'sort', 'position', 'created_by', 'created_at', 'archived_at'],
    fx.lists.lists.map((l) => [l.id, l.title, l.kind, l.color, l.emoji, 'manual', l.position, null, SEED_AT, null]));
  add('list_items', ['id', 'list_id', 'title', 'notes', 'starred', 'due', 'completed', 'position', 'created_by', 'created_at', 'updated_at', 'deleted_at'],
    fx.lists.items.map((i) => [i.id, i.list_id, i.title, i.notes, i.starred ?? false, i.due, i.completed, i.position, null, SEED_AT, SEED_AT, null]));
  // Purchase history for "Buy again": ticked, then cleared (completed + tombstoned) before the fixed clock, so no list shows them.
  const purchases = (fx.lists.purchases ?? []).flatMap((p) => p.days_ago.map((d) => ({ list_id: p.list_id, title: p.title, at: FIXED_NOW - d * 86_400_000 })));
  add('list_items', ['id', 'list_id', 'title', 'notes', 'starred', 'due', 'completed', 'position', 'created_by', 'created_at', 'updated_at', 'deleted_at'],
    purchases.map((p, n) => [`hist-${n + 1}`, p.list_id, p.title, null, false, null, true, 0, null, p.at - 3_600_000, p.at, p.at]));
  add('mock_task_lists', ['id', 'title', 'position'], fx.lists.lists.map((l) => [`morgan:${l.id}`, l.title, l.position]));
  add('list_meta', ['list_id', 'kind', 'color', 'emoji'], fx.lists.lists.map((l) => [l.id, l.kind, l.color, l.emoji]));
  add('mock_tasks', ['id', 'list_id', 'title', 'notes', 'due', 'completed', 'position', 'updated_at'],
    fx.lists.items.map((i) => [i.id, `morgan:${i.list_id}`, i.title, i.notes, i.due, i.completed, i.position, SEED_AT]));

  const c = fx.chores;
  add('chores', ['id', 'title', 'emoji', 'type', 'up_for_grabs', 'rrule', 'start_date', 'until_date', 'time', 'daypart', 'stars', 'notes', 'created_by', 'archived_at'],
    c.chores.map((x) => [x.id, x.title, x.emoji, x.type, x.up_for_grabs, x.rrule, x.start_date, x.until_date, x.time, x.daypart, x.stars, x.notes, x.created_by, null]));
  add('chore_profiles', ['chore_id', 'profile_id'], c.chore_profiles.map((x) => [x.chore_id, x.profile_id]));
  add('exceptions', ['chore_id', 'date', 'kind', 'moved_to'], c.exceptions.map((x) => [x.chore_id, x.date, x.kind, x.moved_to]));
  add('completions', ['id', 'chore_id', 'profile_id', 'date', 'completed_by', 'completed_at', 'stars_awarded'],
    c.completions.map((x) => [x.id, x.chore_id, x.profile_id, x.date, x.completed_by, toEpochMs(x.completed_at), x.stars_awarded]));
  add('star_ledger', ['id', 'profile_id', 'delta', 'reason', 'ref_id', 'at', 'by'],
    c.star_ledger.map((x) => [x.id, x.profile_id, x.delta, x.reason, x.ref_id, toEpochMs(x.at), x.by]));
  add('rewards', ['id', 'name', 'emoji', 'cost', 'repeatable', 'archived_at'], c.rewards.map((x) => [x.id, x.name, x.emoji, x.cost, x.repeatable, null]));
  add('reward_profiles', ['reward_id', 'profile_id'], c.reward_profiles.map((x) => [x.reward_id, x.profile_id]));

  const r = fx.recipes;
  add('recipes', ['id', 'title', 'source_url', 'source_site', 'photo_key', 'emoji', 'servings', 'yield_text', 'prep_minutes', 'cook_minutes', 'tags', 'favourite', 'notes', 'heads_up', 'created_by', 'created_at', 'updated_at'],
    r.recipes.map((x) => [x.id, x.title, x.source_url, x.source_site, x.photo_key, x.emoji, x.servings, x.yield_text, x.prep_minutes, x.cook_minutes, x.tags, x.favourite, x.notes, x.heads_up ?? null, x.created_by, toEpochMs(x.created_at), toEpochMs(x.updated_at)]));
  add('ingredients', ['id', 'recipe_id', 'position', 'raw', 'qty', 'unit', 'item', 'note', 'grp'],
    r.ingredients.map((x) => [x.id, x.recipe_id, x.position, x.raw, x.qty, x.unit, x.item, x.note, x.grp]));
  add('steps', ['id', 'recipe_id', 'position', 'text'], r.steps.map((x) => [x.id, x.recipe_id, x.position, x.text]));
  add('meal_entries', ['id', 'date', 'meal', 'position', 'recipe_id', 'free_text', 'servings', 'cooked_at', 'added_by'],
    fx.meals.meal_entries.map((x) => [x.id, x.date, x.meal, x.position, x.recipe_id, x.free_text, x.servings, toEpochMsOrNull(x.cooked_at), x.added_by]));
  add('pantry_staples', ['item'], fx.pantry.pantry_staples.map((x) => [x.item.trim().toLowerCase()]));

  add('albums', ['id', 'name', 'cover_photo_id', 'created_at', 'created_by'],
    fx.photos.albums.map((x) => [x.id, x.name, x.cover_photo_id, toEpochMs(x.created_at), x.created_by]));
  add('photos', ['id', 'album_id', 'taken_at', 'width', 'height', 'display_key', 'thumb_key', 'uploaded_by', 'created_at', 'caption'],
    fx.photos.photos.map((x) => [x.id, x.album_id, toEpochMsOrNull(x.taken_at), x.width, x.height, x.display_key, x.thumb_key, x.uploaded_by, toEpochMs(x.created_at), x.caption]));

  return s;
}

/** The whole seed as one SQL script (for --sql-only: a file to read, not to run). */
export function buildSeedSql(fx: Fixtures): string {
  return buildSeedStatements(fx).join('\n') + '\n';
}

// ---- the local households ------------------------------------------------------------------------------

/**
 * The second family of the local cloud (demo2): another name and colours, a few rows, and no photos. It exists so an isolation
 * check can tell two households' data apart. Its members are fictional and their emails are on example.org.
 */
export function secondFamilyFixtures(): Fixtures {
  const household: HouseholdFile = {
    name: 'Riverside',
    timezone: 'America/Toronto',
    location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 },
    groceryList: 'groceries',
    members: [
      { id: 'riley', name: 'Riley', color: '#7C5CFA', email: 'riley@example.org', birthday: '1985-05-16' },
      { id: 'sam', name: 'Sam', color: '#2AAFC2', email: 'sam@example.org', birthday: '1981-12-03' },
      { id: 'ivy', name: 'Ivy', color: '#E4572E', kid: true, stars: true, birthday: '2017-06-09' },
    ],
  };
  return {
    household,
    calendar: {
      events: [
        {
          id: 'riv-swim', calendar_id: 'mock-family', title: 'Ivy swimming lesson', start: '2026-10-12T17:30:00-04:00', end: '2026-10-12T18:15:00-04:00',
          all_day: false, member_ids: ['ivy'], location: null, notes: null, rrule: null, created_by: 'riley',
        },
      ],
    },
    lists: {
      lists: [{ id: 'groceries', title: 'Groceries', position: 0, kind: 'shopping', color: '#7C5CFA', emoji: null }],
      items: [
        { id: 'riv-oat', list_id: 'groceries', title: 'Oat milk', notes: null, due: null, completed: false, position: 0 },
        { id: 'riv-eggs', list_id: 'groceries', title: 'Eggs ×12', notes: null, due: null, completed: false, position: 1 },
        { id: 'riv-bread', list_id: 'groceries', title: 'Sourdough', notes: null, due: null, completed: true, position: 2 },
      ],
    },
    chores: { chores: [], chore_profiles: [], exceptions: [], completions: [], star_ledger: [], rewards: [], reward_profiles: [] },
    recipes: { recipes: [], ingredients: [], steps: [] },
    meals: { meal_entries: [] },
    pantry: { pantry_staples: [] },
    photos: { albums: [], photos: [] },
  };
}

/** Which households an entry seeds, with their fixtures. `fx` is the sample data (the example household and the fixture files). */
export function householdPlan(entry: Entry, fx: Fixtures): SeededHousehold[] {
  if (entry === 'self') return [{ household: 'home', fixtures: fx }];
  return [
    { household: 'demo', fixtures: fx },
    { household: 'demo2', fixtures: secondFamilyFixtures() },
  ];
}
