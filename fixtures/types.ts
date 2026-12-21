/**
 * Shapes of the JSON files in this folder. Each file maps almost 1:1 onto D1 tables
 * (see packages/core/worker/src/db/schema.ts). Conventions:
 *  - Instants are ISO 8601 strings WITH offset (e.g. '2026-10-12T15:30:00-04:00'); the seed converts them to epoch ms.
 *  - Days are 'YYYY-MM-DD' in the household zone (America/Toronto).
 *  - Booleans are real JSON booleans; the seed writes 0/1.
 *  - The pinned dev clock is Monday 2026-10-12 15:20 America/Toronto.
 */

// ---- calendar.json -> mock_calendar_events ---------------------------------------------------------
export interface CalendarEventFixture {
  id: string;
  calendar_id: string; // 'family'
  title: string;
  /** Timed: ISO with offset. All-day: 'YYYY-MM-DD'. */
  start: string;
  /** Timed: ISO with offset. All-day: exclusive 'YYYY-MM-DD'. For a recurring event, the end of the FIRST instance. */
  end: string;
  all_day: boolean;
  /** Member ids (morgan, jamie, nora, felix). Empty = whole family. */
  member_ids: string[];
  location: string | null;
  notes: string | null;
  /** RFC 5545 RRULE without the "RRULE:" prefix, e.g. 'FREQ=WEEKLY;BYDAY=MO,WE'. DTSTART is `start`. */
  rrule: string | null;
  created_by: string | null;
}
export interface CalendarFixture {
  events: CalendarEventFixture[];
}

// ---- lists.json -> mock_task_lists + list_meta + mock_tasks ------------------------------------------
export interface ListFixture {
  id: string; // 'groceries' is the household grocery list
  title: string;
  position: number;
  kind: 'shopping' | 'todo';
  color: string | null;
  emoji: string | null;
}
export interface ListItemFixture {
  id: string;
  list_id: string;
  /** Quantities are typed into the title, e.g. 'Avocados ×3'. */
  title: string;
  notes: string | null;
  due: string | null; // 'YYYY-MM-DD'
  /** Only meaningful on to-do lists. Defaults to false. */
  starred?: boolean;
  completed: boolean;
  position: number;
}
export interface ListsFixture {
  lists: ListFixture[];
  items: ListItemFixture[];
  /**
   * Purchase history for "Buy again" (local seed only): each title was ticked and then cleared this many days before the fixed
   * clock, so it is a completed + deleted row that no list shows.
   */
  purchases?: { list_id: string; title: string; days_ago: number[] }[];
}

// ---- weather.json (served directly by the mock WeatherProvider) ----------------------------------------
/** Icon names used by the mocks: 'sun', 'partly', 'cloud', 'rain', 'night'; the rest are reserved for the real provider. */
export type WeatherCondition = 'sun' | 'partly' | 'cloud' | 'rain' | 'night' | 'storm' | 'snow' | 'fog';

export interface WeatherCurrent {
  time: string; // ISO with offset
  condition: WeatherCondition;
  condition_text: string; // 'Partly cloudy'
  is_day: boolean;
  temp_c: number;
  feels_like_c: number;
  humidity_pct: number;
  wind_kmh: number;
  wind_gust_kmh: number;
  wind_dir_deg: number;
  /** Chance of rain right now / this hour, 0 to 100. */
  precip_pct: number;
  pressure_hpa: number;
  uv_index: number;
  uv_label: 'Low' | 'Moderate' | 'High' | 'Very high' | 'Extreme';
  cloud_cover_pct: number;
}
export interface WeatherHour {
  time: string; // ISO with offset, on the hour
  condition: WeatherCondition;
  temp_c: number;
  precip_pct: number;
  wind_kmh: number;
  is_day: boolean;
}
export interface WeatherDay {
  date: string; // 'YYYY-MM-DD'
  condition: WeatherCondition;
  condition_text: string;
  high_c: number;
  low_c: number;
  precip_pct: number;
  precip_mm: number;
  uv_max: number;
  wind_max_kmh: number;
  sunrise: string; // ISO with offset
  sunset: string; // ISO with offset
}
export interface WeatherFixture {
  location: { name: string; latitude: number; longitude: number; timezone: string };
  source: string; // 'Open-Meteo'
  generated_at: string;
  current: WeatherCurrent;
  /** Text shown on the weather page ("Rain from 4 PM ...") and the home chip alert. */
  summary: {
    headline: string;
    body: string;
    rain_window: { start: string; end: string; peak_precip_pct: number } | null;
  };
  /** Next 24 hours starting with the current hour (index 0 = "Now"). */
  hourly: WeatherHour[];
  /** Seven days starting today (index 0 = "Today"). */
  daily: WeatherDay[];
}

// ---- chores.json -> chores, chore_profiles, exceptions, completions, star_ledger, rewards, reward_profiles
export interface ChoreFixture {
  id: string;
  title: string;
  emoji: string | null;
  type: 'chore' | 'routine';
  up_for_grabs: boolean;
  rrule: string | null;
  start_date: string;
  until_date: string | null;
  time: string | null; // 'HH:MM'
  daypart: 'morning' | 'afternoon' | 'evening' | null;
  stars: number;
  notes: string | null;
  created_by: string | null;
}
export interface ChoreProfileFixture {
  chore_id: string;
  profile_id: string;
}
export interface ChoreExceptionFixture {
  chore_id: string;
  date: string;
  kind: 'skip' | 'moved';
  moved_to: string | null;
}
export interface CompletionFixture {
  id: number;
  chore_id: string;
  profile_id: string | null;
  date: string;
  completed_by: string | null;
  completed_at: string; // ISO with offset
  stars_awarded: number;
}
export interface StarLedgerFixture {
  id: number;
  profile_id: string;
  delta: number;
  reason: 'chore' | 'manual' | 'redeem';
  /** chore rows: the completion id as text; redeem rows: the reward id. */
  ref_id: string | null;
  at: string; // ISO with offset
  by: string | null;
}
export interface RewardFixture {
  id: string;
  name: string;
  emoji: string | null;
  cost: number;
  repeatable: boolean;
}
export interface RewardProfileFixture {
  reward_id: string;
  profile_id: string;
}
export interface ChoresFixture {
  chores: ChoreFixture[];
  chore_profiles: ChoreProfileFixture[];
  exceptions: ChoreExceptionFixture[];
  completions: CompletionFixture[];
  star_ledger: StarLedgerFixture[];
  rewards: RewardFixture[];
  reward_profiles: RewardProfileFixture[];
}

// ---- recipes.json -> recipes, ingredients, steps ---------------------------------------------------------
export interface RecipeFixture {
  id: string;
  title: string;
  source_url: string | null;
  source_site: string | null;
  photo_key: string | null; // R2 key, e.g. 'recipes/rcp-fajitas.webp'
  emoji: string | null;
  servings: number | null;
  yield_text: string | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  tags: string[];
  favourite: boolean;
  notes: string | null;
  /** advance prep; absent = not worked out yet (computed on first read) */
  heads_up?: { text: string; kind: string; lead_minutes: number | null }[];
  created_by: string | null;
  created_at: string; // ISO with offset
  updated_at: string;
}
export interface IngredientFixture {
  id: number;
  recipe_id: string;
  position: number;
  raw: string;
  qty: number | null;
  unit: string | null;
  item: string | null;
  note: string | null;
  grp: string | null;
}
export interface StepFixture {
  id: number;
  recipe_id: string;
  position: number;
  text: string;
}
export interface RecipesFixture {
  recipes: RecipeFixture[];
  ingredients: IngredientFixture[];
  steps: StepFixture[];
}

// ---- meals.json -> meal_entries -------------------------------------------------------------------------------
export interface MealEntryFixture {
  id: string;
  date: string;
  meal: 'breakfast' | 'lunch' | 'dinner';
  position: number;
  recipe_id: string | null;
  free_text: string | null;
  servings: number | null;
  cooked_at: string | null; // ISO with offset
  added_by: string | null;
}
export interface MealsFixture {
  meal_entries: MealEntryFixture[];
}

// ---- pantry.json -> pantry_staples ---------------------------------------------------------------------------
export interface PantryFixture {
  pantry_staples: { item: string }[];
}

// ---- photos.json -> albums + photos (images live in fixtures/photos/<key>) --------------------------------
export interface AlbumFixture {
  id: string;
  name: string;
  cover_photo_id: string | null;
  created_at: string;
  created_by: string | null;
}
export interface PhotoFixture {
  id: string; // fake content hash: first 16 hex of sha1(label)
  album_id: string;
  /** Text drawn onto the placeholder image. Not stored in D1. */
  label: string;
  caption: string | null;
  taken_at: string | null; // ISO with offset
  width: number;
  height: number;
  display_key: string; // 'display/<id>.webp'
  thumb_key: string; // 'thumb/<id>.webp'
  uploaded_by: string | null;
  created_at: string;
}
export interface PhotosFixture {
  albums: AlbumFixture[];
  photos: PhotoFixture[];
}

// ---- pages/index.json (mock PageFetcher) -------------------------------------------------------------
export interface PagesIndexFixture {
  _note?: string;
  /** URL -> file name inside fixtures/pages/ (served as text/html). */
  pages: Record<string, string>;
}

// ---- captions/index.json (mock RecipeExtractor) --------------------------------------------------------
export type DraftFlag = 'guessed' | 'missing' | 'unparsed';
export interface DraftIngredient {
  raw: string;
  qty: number | null;
  unit: string | null;
  item: string | null;
  note: string | null;
  grp: string | null;
  flag?: DraftFlag;
}
export interface RecipeDraft {
  title: string;
  servings: number | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  tags: string[];
  ingredients: DraftIngredient[];
  steps: string[];
  source_url?: string;
  source_site?: string;
}
export interface CaptionsIndexFixture {
  /** Human-readable description of the draft shape. */
  shape: string;
  captions: { file: string; match_contains: string; draft: RecipeDraft }[];
}
