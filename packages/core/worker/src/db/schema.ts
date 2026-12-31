/**
 * Drizzle schema for the WHOLE app. Other agents must not need to change this file;
 * if they do, regenerate with `npm run db:generate -w @fd/worker` and tell the owner.
 *
 * Timestamp convention (used everywhere):
 *  - instants (created_at, updated_at, expires_at, completed_at, at ...) are INTEGER epoch milliseconds (UTC).
 *  - calendar days (date, start_date, until_date, taken day ...) are TEXT 'YYYY-MM-DD' in the household time zone.
 *  - mock_calendar_events.start / end are TEXT: ISO 8601 with offset for timed events
 *    ('2026-10-12T15:30:00-04:00'), or 'YYYY-MM-DD' for all-day events (end is exclusive, as in Google).
 *  - booleans are INTEGER 0/1 (drizzle mode 'boolean'); JSON columns are TEXT holding JSON (mode 'json').
 */
import { sql } from 'drizzle-orm';
import type { AisleId, Entitlements, HeadsUpItem, NavId } from '@fd/shared';
import { sqliteTable, text, integer, real, primaryKey, index, uniqueIndex, check, customType } from 'drizzle-orm/sqlite-core';

const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>();
/** A JSON column that reads malformed text as null instead of throwing (the caller then recomputes), for values that can be derived again. */
const lenientJson = <T>(name: string) =>
  customType<{ data: T | null; driverData: string }>({
    dataType: () => 'text',
    toDriver: (v) => (v === null ? (null as never) : JSON.stringify(v)),
    fromDriver: (v) => {
      try {
        return JSON.parse(v) as T;
      } catch {
        return null;
      }
    },
  })(name);
const bool = (name: string) => integer(name, { mode: 'boolean' });

// ---- auth -------------------------------------------------------------------------------------

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(), // HMAC-SHA256(token, SESSION_KEY), hex. The raw token is never stored.
    kind: text('kind', { enum: ['phone', 'frame'] }).notNull(),
    member_id: text('member_id'), // null for frames
    device_name: text('device_name').notNull(),
    user_agent: text('user_agent'),
    created_at: integer('created_at').notNull(),
    last_seen_at: integer('last_seen_at').notNull(),
    expires_at: integer('expires_at').notNull(),
  },
  (t) => [index('sessions_expires').on(t.expires_at)],
);

/** Recovery links from `npm run signin-link`: one member, 10 minutes, single use. The raw token is never stored. */
export const signinLinks = sqliteTable('signin_links', {
  token_hash: text('token_hash').primaryKey(), // SHA-256(token), hex
  member_id: text('member_id').notNull(),
  created_at: integer('created_at').notNull(),
  expires_at: integer('expires_at').notNull(),
  used_at: integer('used_at'),
});

/** Rate-limit counters for windows the rate-limit binding cannot do (e.g. the no-binding fallback). */
export const authCounters = sqliteTable('auth_counters', {
  key: text('key').primaryKey(),
  window_start: integer('window_start').notNull(),
  count: integer('count').notNull().default(0),
});

export const pairings = sqliteTable('pairings', {
  id: text('id').primaryKey(),
  code_hash: text('code_hash').notNull(),
  secret_hash: text('secret_hash').notNull(),
  status: text('status', { enum: ['pending', 'approved', 'claimed', 'expired'] }).notNull(),
  /** Which page started it: /pair (frame) or /signin (another device). Sets the approver's default choice. */
  started_from: text('started_from', { enum: ['pair', 'signin'] }).notNull().default('pair'),
  /** What the approver chose: a phone session for the approver, or a shared frame. Set on approval. */
  kind: text('kind', { enum: ['phone', 'frame'] }),
  device_name: text('device_name'),
  approved_by: text('approved_by'), // member id
  /** Validated post-sign-in path, for a phone or laptop pairing (/signin/device). Null for a frame. */
  next_path: text('next_path'),
  created_at: integer('created_at').notNull(),
  expires_at: integer('expires_at').notNull(),
  user_agent: text('user_agent'),
  ip_hint: text('ip_hint'),
});

// ---- mock providers (local dev only; real providers use Google) ------------------------------------

export const mockCalendarEvents = sqliteTable('mock_calendar_events', {
  id: text('id').primaryKey(),
  calendar_id: text('calendar_id').notNull(),
  title: text('title').notNull(),
  start: text('start').notNull(),
  end: text('end').notNull(),
  all_day: bool('all_day').notNull().default(false),
  member_ids: json<string[]>('member_ids').notNull().default([]),
  location: text('location'),
  notes: text('notes'),
  rrule: text('rrule'),
  created_by: text('created_by'),
  updated_at: integer('updated_at').notNull(),
  /** Google colorId ('1'..'11') of a meal event; null for the app's own events (provider mark, see providers/types.ts) */
  color_id: text('color_id'),
  /** 'YYYY-MM-DD:meal' of a meal event (Google's fd_meal); null for the app's own events */
  meal_key: text('meal_key'),
});

export const mockTaskLists = sqliteTable('mock_task_lists', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  position: integer('position').notNull().default(0),
});

export const mockTasks = sqliteTable(
  'mock_tasks',
  {
    id: text('id').primaryKey(),
    list_id: text('list_id').notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    due: text('due'), // 'YYYY-MM-DD' (Google Tasks due is date-only)
    completed: bool('completed').notNull().default(false),
    position: integer('position').notNull().default(0),
    /** the id of the parent task (a subtask), as Google's `parent`; null = top level */
    parent: text('parent'),
    updated_at: integer('updated_at').notNull(),
    /** tombstone, as Google keeps them: 'deleted' (removed) or 'cleared' ("Clear checked"); null = on the list */
    removed_as: text('removed_as', { enum: ['deleted', 'cleared'] }),
  },
  (t) => [index('mock_tasks_list').on(t.list_id)],
);

/** List config (kind, colour, emoji) keyed by Tasks list id. D1 even in production, it is config only. */
export const listMeta = sqliteTable('list_meta', {
  list_id: text('list_id').primaryKey(),
  kind: text('kind', { enum: ['shopping', 'todo'] }).notNull(),
  color: text('color'),
  emoji: text('emoji'),
});

// ---- chores (plan section 3) ------------------------------------------------------------------

export const chores = sqliteTable('chores', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  emoji: text('emoji'),
  type: text('type', { enum: ['chore', 'routine'] }).notNull(),
  up_for_grabs: bool('up_for_grabs').notNull().default(false),
  rrule: text('rrule'), // null = one-off on start_date
  start_date: text('start_date').notNull(),
  until_date: text('until_date'),
  time: text('time'), // 'HH:MM', chores only, optional
  daypart: text('daypart', { enum: ['morning', 'afternoon', 'evening'] }), // routines
  stars: integer('stars').notNull().default(0),
  notes: text('notes'),
  created_by: text('created_by'),
  archived_at: integer('archived_at'),
});

export const choreProfiles = sqliteTable(
  'chore_profiles',
  { chore_id: text('chore_id').notNull(), profile_id: text('profile_id').notNull() },
  (t) => [primaryKey({ columns: [t.chore_id, t.profile_id] })],
);

export const exceptions = sqliteTable(
  'exceptions',
  {
    chore_id: text('chore_id').notNull(),
    date: text('date').notNull(),
    kind: text('kind', { enum: ['skip', 'moved'] }).notNull(),
    moved_to: text('moved_to'),
  },
  (t) => [primaryKey({ columns: [t.chore_id, t.date] })],
);

export const completions = sqliteTable(
  'completions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    chore_id: text('chore_id').notNull(),
    profile_id: text('profile_id'), // null for up-for-grabs until someone ticks it (then set)
    date: text('date').notNull(),
    completed_by: text('completed_by'),
    completed_at: integer('completed_at').notNull(),
    stars_awarded: integer('stars_awarded').notNull().default(0),
  },
  (t) => [index('completions_chore_date').on(t.chore_id, t.date)],
);

/** A household chore occurrence (one date) mirrored as a Google Task (chores/sync.ts). Open links only exist for today or later. */
export const choreTaskLinks = sqliteTable(
  'chore_task_links',
  {
    chore_id: text('chore_id').notNull(),
    date: text('date').notNull(),
    list_id: text('list_id').notNull(),
    task_id: text('task_id').notNull(),
    synced_at: integer('synced_at'), // last confirmed write to Google; null = a write failed and the pass will retry it
  },
  (t) => [primaryKey({ columns: [t.chore_id, t.date] }), index('chore_task_links_task').on(t.list_id, t.task_id)],
);

export const starLedger = sqliteTable(
  'star_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profile_id: text('profile_id').notNull(),
    delta: integer('delta').notNull(),
    reason: text('reason', { enum: ['chore', 'manual', 'redeem'] }).notNull(),
    ref_id: text('ref_id'), // chore id, reward id, or completion id as text
    at: integer('at').notNull(),
    by: text('by'),
  },
  (t) => [index('star_ledger_profile').on(t.profile_id)],
);

export const rewards = sqliteTable('rewards', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  emoji: text('emoji'),
  cost: integer('cost').notNull(),
  repeatable: bool('repeatable').notNull().default(true),
  archived_at: integer('archived_at'),
});

export const rewardProfiles = sqliteTable(
  'reward_profiles',
  { reward_id: text('reward_id').notNull(), profile_id: text('profile_id').notNull() },
  (t) => [primaryKey({ columns: [t.reward_id, t.profile_id] })],
);

// ---- meals and recipes (plan section 5) -----------------------------------------------------------

export const recipes = sqliteTable('recipes', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  source_url: text('source_url'),
  source_site: text('source_site'),
  photo_key: text('photo_key'), // R2 key
  emoji: text('emoji'),
  servings: integer('servings'),
  yield_text: text('yield_text'),
  prep_minutes: integer('prep_minutes'),
  cook_minutes: integer('cook_minutes'),
  tags: json<string[]>('tags').notNull().default([]),
  favourite: bool('favourite').notNull().default(false),
  notes: text('notes'),
  /** Advance-prep notes ("Marinate for 24 hours"). null = not worked out yet (computed on first read), [] = none. */
  heads_up: lenientJson<HeadsUpItem[]>('heads_up'),
  created_by: text('created_by'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

export const ingredients = sqliteTable(
  'ingredients',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    recipe_id: text('recipe_id').notNull(),
    position: integer('position').notNull(),
    raw: text('raw').notNull(),
    qty: real('qty'),
    unit: text('unit'),
    item: text('item'),
    note: text('note'),
    grp: text('grp'), // "group" is reserved in SQL
  },
  (t) => [index('ingredients_recipe').on(t.recipe_id, t.position)],
);

export const steps = sqliteTable(
  'steps',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    recipe_id: text('recipe_id').notNull(),
    position: integer('position').notNull(),
    text: text('text').notNull(),
  },
  (t) => [index('steps_recipe').on(t.recipe_id, t.position)],
);

export const mealEntries = sqliteTable(
  'meal_entries',
  {
    id: text('id').primaryKey(),
    date: text('date').notNull(),
    meal: text('meal', { enum: ['breakfast', 'lunch', 'dinner', 'other'] }).notNull(),
    position: integer('position').notNull().default(0),
    recipe_id: text('recipe_id'),
    free_text: text('free_text'), // "Leftovers", "Eat out"
    servings: integer('servings'),
    cooked_at: integer('cooked_at'),
    added_by: text('added_by'),
    note: text('note'),
  },
  (t) => [index('meal_entries_date').on(t.date, t.meal)],
);

/**
 * The family calendar event of one meal slot (meals/calendar-sync.ts): one event per day and slot, however many dishes.
 * event_id null = the create has not succeeded yet; synced_at null = the last write failed and the cron retries it.
 * A row is removed once its event is gone from Google, so a row with an event_id always names an event to delete.
 */
export const mealEventLinks = sqliteTable(
  'meal_event_links',
  {
    date: text('date').notNull(),
    meal: text('meal', { enum: ['breakfast', 'lunch', 'dinner'] }).notNull(),
    calendar_id: text('calendar_id').notNull(),
    event_id: text('event_id'),
    synced_at: integer('synced_at'), // epoch ms of the last confirmed write; null = pending
  },
  (t) => [primaryKey({ columns: [t.date, t.meal] }), index('meal_event_links_pending').on(t.synced_at)],
);

export const pantryStaples = sqliteTable('pantry_staples', { item: text('item').primaryKey() });

export const drafts = sqliteTable('drafts', {
  id: text('id').primaryKey(),
  source_type: text('source_type', { enum: ['url', 'caption', 'photo', 'manual'] }).notNull(),
  status: text('status', { enum: ['pending', 'ready', 'saved', 'failed'] }).notNull().default('pending'),
  input_ref: text('input_ref'), // url, caption text, or R2 key of the photo
  draft_json: json<unknown>('draft_json'),
  created_by: text('created_by'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
});

// ---- photos (plan section 6) --------------------------------------------------------------------

export const albums = sqliteTable('albums', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  cover_photo_id: text('cover_photo_id'),
  created_at: integer('created_at').notNull(),
  created_by: text('created_by'),
});

export const photos = sqliteTable(
  'photos',
  {
    id: text('id').primaryKey(), // content hash
    album_id: text('album_id').notNull(),
    taken_at: integer('taken_at'), // epoch ms; "on this day" uses the household-zone date of this
    width: integer('width'),
    height: integer('height'),
    display_key: text('display_key').notNull(), // R2 key, e.g. display/<hash>.webp
    thumb_key: text('thumb_key').notNull(),
    /** display and thumb bytes as stored: what the photo_bytes total counts for it (entitlements/usage.ts) */
    bytes: integer('bytes').notNull().default(0),
    uploaded_by: text('uploaded_by'),
    created_at: integer('created_at').notNull(),
    caption: text('caption'),
  },
  (t) => [index('photos_album').on(t.album_id), uniqueIndex('photos_album_id').on(t.album_id, t.id)],
);


// ---- household (the family: settings, members, change log) --------------------------------------

/** The household's settings: one row, id = 1. No row (or no members) means not set up: the Worker serves only /signin. */
export const householdSettings = sqliteTable(
  'household_settings',
  {
    id: integer('id').primaryKey(),
    name: text('name').notNull(),
    timezone: text('timezone').notNull(), // IANA zone, e.g. America/Toronto
    location_name: text('location_name').notNull(), // weather location, for Open-Meteo
    lat: real('lat').notNull(),
    lon: real('lon').notNull(),
    calendar: text('calendar'), // Google calendar id or email for the family calendar; null = the account's primary
    grocery_list: text('grocery_list'), // app list id (lists.id); null or stale = the first list marked 'shopping'
    primary_member: text('primary_member').notNull(), // the primary adult (members.id): runs the household Google duties. No default: every write names one.
    chores_list: text('chores_list'), // Tasks list id for up-for-grabs chores (chores/sync.ts); null = not synced
    meals_to_calendar: bool('meals_to_calendar').notNull().default(false), // planned meals go on the family calendar (meals/calendar-sync.ts)
    meals_calendar_slots: json<('breakfast' | 'lunch' | 'dinner')[]>('meals_calendar_slots').notNull().default(['dinner']),
    meal_times: json<Record<'breakfast' | 'lunch' | 'dinner', string>>('meal_times')
      .notNull()
      .default({ breakfast: '07:30', lunch: '12:00', dinner: '17:30' }), // 'HH:MM' start per slot
    meals_color: text('meals_color').notNull().default('10'), // Google colorId '1'..'11' (10 = Basil)
    nav: json<{ order: NavId[]; hidden: NavId[] }>('nav'), // side bar order and hidden sections; null = the app's own
    frame_family_settings: bool('frame_family_settings').notNull().default(true), // wall frames may change the family-safe settings (auth/roles.ts)
    updated_at: integer('updated_at').notNull(),
    updated_by: text('updated_by'), // member id, 'frame:<device name>', or 'import'
  },
  (t) => [check('household_settings_singleton', sql`${t.id} = 1`)],
);

/** Family members. The id is a stable slug (never changes); archived members stay for history but can't sign in. */
export const members = sqliteTable(
  'members',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    color: text('color').notNull(), // '#RRGGBB'
    email: text('email').unique(), // lower-cased; only adults (kid = 0) have one, and only adults can sign in
    kid: bool('kid').notNull().default(false),
    stars: bool('stars').notNull().default(false),
    calendar: text('calendar'), // a Google calendar id or null (none: nothing synced or shown)
    calendar_owner: text('calendar_owner'), // the adult whose Google connection reads and writes `calendar`; null when no calendar
    birthday: text('birthday'), // 'YYYY-MM-DD' with the birth year (the age is shown); null = not set (calendar/birthdays.ts)
    position: integer('position').notNull().default(0),
    archived_at: integer('archived_at'),
  },
  (t) => [index('members_position').on(t.position)],
);

/** Every household write, newest last. `by` is the member id (or 'import' for the CLI). Member emails are never logged. */
export const householdLog = sqliteTable('household_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: integer('at').notNull(),
  by: text('by').notNull(),
  action: text('action').notNull(),
  detail: json<Record<string, unknown>>('detail'),
});

// ---------------------------------------------------------------------------------------------------------------
// Plan and usage (entitlements/). The plan is what the control plane last pushed (absent: the object's defaults). The counters
// are running totals kept in the same transaction as the write they count: photo_bytes, and ai:<YYYY-MM> per month.

export const planState = sqliteTable('plan_state', {
  id: integer('id').primaryKey(),
  entitlements: json<Entitlements>('entitlements').notNull(),
  updated_at: integer('updated_at').notNull(),
});

export const usageCounters = sqliteTable('usage_counters', {
  key: text('key').primaryKey(),
  value: integer('value').notNull().default(0),
});

// ---------------------------------------------------------------------------------------------------------------
// App-owned lists, mirrored out to each adult's Google Tasks (docs/design/per-user-sync.md)

export const lists = sqliteTable('lists', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  kind: text('kind', { enum: ['shopping', 'todo'] }).notNull().default('todo'),
  color: text('color'),
  emoji: text('emoji'),
  sort: text('sort', { enum: ['manual', 'due', 'aisle'] }).notNull().default('manual'),
  aisle_order: json<AisleId[]>('aisle_order'), // shopping lists sorted by aisle: every aisle id once, 'other' last; null = default walking order
  position: integer('position').notNull().default(0),
  created_by: text('created_by'),
  created_at: integer('created_at').notNull(),
  archived_at: integer('archived_at'),
});

export const listItems = sqliteTable(
  'list_items',
  {
    id: text('id').primaryKey(),
    list_id: text('list_id').notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    starred: bool('starred').notNull().default(false),
    due: text('due'), // 'YYYY-MM-DD' in the household zone
    aisle: text('aisle'), // shopping lists: the store aisle (lists/aisles.ts); null = not placed yet, computed on read
    completed: bool('completed').notNull().default(false),
    position: real('position').notNull().default(0),
    /** subtasks: the id of the parent item (same list, itself top level; lists/items.ts keeps this true). Null = top level. */
    parent_id: text('parent_id'),
    created_by: text('created_by'),
    created_at: integer('created_at').notNull(),
    updated_at: integer('updated_at').notNull(),
    deleted_at: integer('deleted_at'), // tombstone: kept so a delete isn't undone by a Google pull
  },
  (t) => [index('list_items_list').on(t.list_id, t.deleted_at, t.position), index('list_items_parent').on(t.list_id, t.parent_id)],
);

/** What the household (or the AI, once) decided an item name belongs to; beats the built-in dictionary (lists/aisles.ts). */
export const aisleNames = sqliteTable('aisle_names', {
  name: text('name').primaryKey(), // normalizeName(title)
  aisle: text('aisle').notNull(),
  source: text('source', { enum: ['user', 'ai'] }).notNull(),
  updated_at: integer('updated_at').notNull(),
});

/** One adult's mirror of one app list into one of their Google Tasks lists. */
export const listSyncs = sqliteTable(
  'list_syncs',
  {
    id: text('id').primaryKey(),
    list_id: text('list_id').notNull(),
    member_id: text('member_id').notNull(),
    google_list_id: text('google_list_id').notNull(),
    status: text('status', { enum: ['active', 'paused', 'error'] }).notNull().default('active'),
    error: text('error'),
    last_pulled_at: integer('last_pulled_at'),
    created_at: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('list_syncs_list_member').on(t.list_id, t.member_id)],
);

export const itemLinks = sqliteTable(
  'item_links',
  {
    item_id: text('item_id').notNull(),
    sync_id: text('sync_id').notNull(),
    task_id: text('task_id').notNull(),
    google_updated: integer('google_updated'), // Google's `updated` we last wrote or read: echo suppression
    synced_at: integer('synced_at'), // null = a push failed; the cron retries
  },
  (t) => [primaryKey({ columns: [t.item_id, t.sync_id] }), index('item_links_task').on(t.sync_id, t.task_id)],
);

/** "My chores to my Tasks": an adult's mirror of chores assigned to them. */
export const choreMirrors = sqliteTable('chore_mirrors', {
  member_id: text('member_id').primaryKey(),
  google_list_id: text('google_list_id').notNull(),
  status: text('status', { enum: ['active', 'paused', 'error'] }).notNull().default('active'),
  error: text('error'),
  last_pulled_at: integer('last_pulled_at'),
  created_at: integer('created_at').notNull(),
});

export const memberChoreLinks = sqliteTable(
  'member_chore_links',
  {
    member_id: text('member_id').notNull(),
    chore_id: text('chore_id').notNull(),
    date: text('date').notNull(),
    task_id: text('task_id').notNull(),
    synced_at: integer('synced_at'),
  },
  (t) => [primaryKey({ columns: [t.member_id, t.chore_id, t.date] }), index('member_chore_links_task').on(t.member_id, t.task_id)],
);

// ---------------------------------------------------------------------------------------------------------------
// Calendar read cache: Google stays the source of truth; the cron keeps this in step with syncToken

export const calCacheEvents = sqliteTable(
  'cal_cache_events',
  {
    calendar_id: text('calendar_id').notNull(),
    event_id: text('event_id').notNull(), // Google instance id (singleEvents expansion)
    ical_uid: text('ical_uid'),
    start_day: text('start_day').notNull(), // YYYY-MM-DD in the household zone, for range queries
    end_day: text('end_day').notNull(), // inclusive last day
    data: text('data', { mode: 'json' }).notNull(), // the provider's normalised event
    updated_at: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.calendar_id, t.event_id] }), index('cal_cache_range').on(t.start_day, t.end_day)],
);

export const calSyncState = sqliteTable('cal_sync_state', {
  calendar_id: text('calendar_id').primaryKey(),
  owner_member: text('owner_member'), // whose connection read it last
  sync_token: text('sync_token'),
  window_from: text('window_from'),
  window_to: text('window_to'),
  synced_at: integer('synced_at'),
  error: text('error'),
});

// ---------------------------------------------------------------------------------------------------------------
// Notes and drawings (shared with the household)

export const notes = sqliteTable(
  'notes',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull().default(''),
    body: text('body').notNull().default(''),
    color: text('color'),
    pinned: bool('pinned').notNull().default(false),
    position: real('position').notNull().default(0),
    created_by: text('created_by'),
    updated_by: text('updated_by'),
    created_at: integer('created_at').notNull(),
    updated_at: integer('updated_at').notNull(),
    archived_at: integer('archived_at'),
  },
  (t) => [index('notes_order').on(t.archived_at, t.pinned, t.updated_at)],
);

export const drawings = sqliteTable(
  'drawings',
  {
    id: text('id').primaryKey(),
    title: text('title'),
    image_key: text('image_key').notNull(), // R2 key of the PNG
    thumb_key: text('thumb_key').notNull(),
    /** image and thumb bytes as stored: what the photo_bytes total counts for it */
    bytes: integer('bytes').notNull().default(0),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    created_by: text('created_by'),
    created_at: integer('created_at').notNull(),
    updated_at: integer('updated_at').notNull(),
  },
  (t) => [index('drawings_recent').on(t.created_at)],
);

/**
 * A member's recipe import token (Settings > Connected apps): lets an iOS Shortcut post a link, text or file to
 * /api/recipes/import/inbox. One per member; only the SHA-256 of the token is kept (the token is shown once).
 */
export const importTokens = sqliteTable('import_tokens', {
  member_id: text('member_id').primaryKey(),
  token_hash: text('token_hash').notNull().unique(),
  created_at: integer('created_at').notNull(),
  last_used_at: integer('last_used_at'),
});

/**
 * Personal access tokens for assistants (Settings > Connected apps, POST /mcp): several per adult, each with a scope. Only the
 * SHA-256 of a token is kept (the token is shown once).
 */
export const mcpTokens = sqliteTable(
  'mcp_tokens',
  {
    id: text('id').primaryKey(),
    member_id: text('member_id').notNull(),
    name: text('name').notNull(),
    scope: text('scope', { enum: ['read', 'read_write'] }).notNull(),
    token_hash: text('token_hash').notNull().unique(),
    created_at: integer('created_at').notNull(),
    last_used_at: integer('last_used_at'),
  },
  (t) => [index('mcp_tokens_member').on(t.member_id)],
);

/**
 * Apps an adult connected with OAuth (Claude, ChatGPT: front/oauth.tsx), one row per consent. Only hashes of the access and
 * refresh tokens are kept; each refresh replaces both. `expires_at` is when the refresh token stops working.
 */
export const oauthGrants = sqliteTable(
  'oauth_grants',
  {
    id: text('id').primaryKey(),
    member_id: text('member_id').notNull(),
    client_id: text('client_id').notNull(),
    client_name: text('client_name').notNull(),
    redirect_host: text('redirect_host').notNull(),
    scope: text('scope', { enum: ['read', 'read_write'] }).notNull(),
    access_hash: text('access_hash').notNull().unique(),
    access_expires_at: integer('access_expires_at').notNull(),
    refresh_hash: text('refresh_hash').notNull().unique(),
    expires_at: integer('expires_at').notNull(),
    created_at: integer('created_at').notNull(),
    last_used_at: integer('last_used_at'),
  },
  (t) => [index('oauth_grants_member').on(t.member_id)],
);

/** Refresh tokens already exchanged: one presented again revokes its grant. */
export const oauthUsedRefresh = sqliteTable('oauth_used_refresh', {
  hash: text('hash').primaryKey(),
  grant_id: text('grant_id').notNull(),
  used_at: integer('used_at').notNull(),
});

// ---------------------------------------------------------------------------------------------------------------
// The built-in calendar (providers/builtin-calendar.ts): events the household keeps itself, with no Google needed. Times follow the
// conventions above: timed ISO with offset in the household zone, all-day 'YYYY-MM-DD' (end exclusive).

export const calendarEvents = sqliteTable(
  'calendar_events',
  {
    id: text('id').primaryKey(),
    calendar_id: text('calendar_id').notNull(), // 'builtin' (the id in a client event id names the calendar)
    title: text('title').notNull(),
    start: text('start').notNull(),
    end: text('end').notNull(),
    all_day: bool('all_day').notNull().default(false),
    member_ids: json<string[]>('member_ids').notNull().default([]),
    location: text('location'),
    notes: text('notes'),
    /** a series master: its RRULE body (no DTSTART, the start is DTSTART); null for a single event and for an override */
    rrule: text('rrule'),
    /** a series master: the occurrence days ('YYYY-MM-DD') taken out of the series by "this event" removals and edits */
    exdates: json<string[]>('exdates').notNull().default([]),
    /** an override (one occurrence changed on its own): the series master it belongs to */
    series_id: text('series_id'),
    /** an override: the day ('YYYY-MM-DD') of the occurrence it replaces */
    original_date: text('original_date'),
    created_by: text('created_by'),
    updated_at: integer('updated_at').notNull(),
    /** Google colorId ('1'..'11') of a meal event; null for the app's own events (provider mark, see providers/types.ts) */
    color_id: text('color_id'),
    /** 'YYYY-MM-DD:meal' of a meal event; null for the app's own events */
    meal_key: text('meal_key'),
  },
  (t) => [index('calendar_events_series').on(t.series_id)],
);

/**
 * An ICS subscription (calendar/feeds.ts). Its events are cached in cal_cache_events under calendar id `ics:<id>`.
 * url_sealed is the address sealed with SESSION_KEY (google/crypto.ts): never stored or logged in the clear. host and tail
 * (its last four characters) are what the app shows of it.
 */
export const calendarSubscriptions = sqliteTable('calendar_subscriptions', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url_sealed: text('url_sealed').notNull(),
  host: text('host').notNull(),
  tail: text('tail').notNull(),
  color: text('color'), // '#RRGGBB' or null
  member_ids: json<string[]>('member_ids').notNull().default([]),
  added_by: text('added_by'),
  created_at: integer('created_at').notNull(),
  last_synced_at: integer('last_synced_at'), // epoch ms of the last successful refresh
  last_error: text('last_error'), // a short code (see CalendarSubscription in @fd/shared), null when the last refresh worked
  etag: text('etag'),
  last_modified: text('last_modified'),
  /** epoch ms of the next refresh: hourly, or backed off after failures (up to a day) */
  next_sync_at: integer('next_sync_at').notNull().default(0),
  failures: integer('failures').notNull().default(0),
});

// ---- push notifications -----------------------------------------------------------------------

/** A member's native mobile push token (APNs / FCM). Pruned when the provider reports it permanently invalid. */
export const pushDevices = sqliteTable(
  'push_devices',
  {
    id: text('id').primaryKey(),
    member_id: text('member_id').notNull(),
    session_id: text('session_id'),
    platform: text('platform', { enum: ['ios', 'android'] }).notNull(),
    token: text('token').notNull(),
    device_name: text('device_name'),
    created_at: integer('created_at').notNull(),
    updated_at: integer('updated_at').notNull(),
  },
  (t) => [uniqueIndex('push_devices_token').on(t.token), index('push_devices_member').on(t.member_id)],
);

/** Per-member push notification preferences. Absent row uses defaults (enabled, calendar/chores/meals on, lists off). */
export const pushPrefs = sqliteTable('push_prefs', {
  member_id: text('member_id').primaryKey(),
  enabled: bool('enabled').notNull().default(true),
  calendar: bool('calendar').notNull().default(true),
  chores: bool('chores').notNull().default(true),
  meals: bool('meals').notNull().default(true),
  lists: bool('lists').notNull().default(false),
  /** how the host's own notices reach the member (push/notice.ts) */
  notice_channel: text('notice_channel', { enum: ['push', 'email', 'both'] }).notNull().default('both'),
  updated_at: integer('updated_at').notNull(),
});
