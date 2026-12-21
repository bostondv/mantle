export interface Ingredient {
  id?: number;
  position: number;
  raw: string;
  qty: number | null;
  /** normalised: tsp, tbsp, cup, g, kg, ml, l, oz, lb, clove, can, pinch... */
  unit: string | null;
  item: string | null;
  note: string | null;
  grp: string | null;
  /** "1½ lb" / "3" (quantity and unit, scaled when ?servings= is given); null without a quantity */
  qty_text: string | null;
  /** true when the line could not be split into quantity and item (shown as written, flagged in review) */
  unparsed: boolean;
}
/** An ingredient in a request: send `raw` alone to have it parsed, or the split fields to store them as given. */
export interface IngredientInput {
  raw: string;
  qty?: number | null;
  unit?: string | null;
  item?: string | null;
  note?: string | null;
  grp?: string | null;
}
export interface Step {
  position: number;
  text: string;
}

/** What kind of advance prep a heads-up is about. */
export type HeadsUpKind = 'marinate' | 'soak' | 'chill' | 'rise' | 'thaw' | 'rest' | 'make_ahead' | 'other';
/** Advance prep to start well before cooking ("Marinate for 24 hours"). `lead_minutes`: how long before the meal it must start; null when unknown. */
export interface HeadsUpItem {
  text: string;
  kind: HeadsUpKind;
  lead_minutes: number | null;
}
/** A heads-up in a request: `kind` and `lead_minutes` are worked out from `text` when absent. */
export interface HeadsUpInput {
  text: string;
  kind?: HeadsUpKind;
  lead_minutes?: number | null;
}

export interface Recipe {
  id: string;
  title: string;
  source_url: string | null;
  source_site: string | null;
  /** R2 key */
  photo_key: string | null;
  /** `/api/recipes/:id/photo?v=<updated_at>`, null without a photo (use `emoji`) */
  photo_url: string | null;
  emoji: string | null;
  servings: number | null;
  yield_text: string | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  tags: string[];
  favourite: boolean;
  notes: string | null;
  /** advance prep shown above the ingredients; [] when none (worked out on first read for older recipes) */
  heads_up: HeadsUpItem[];
  created_by: string | null;
  created_at: number;
  updated_at: number;
  /** 'YYYY-MM-DD' of the latest cooked meal entry (computed from meal entries) */
  last_cooked: string | null;
  times_cooked: number;
  /** prep + cook, null when neither is known */
  total_minutes: number | null;
  /** never cooked and added in the last 30 days (the "New" tag) */
  is_new: boolean;
  /** GET /api/recipes/:id?servings=N: factor applied to the quantities (1 when absent) */
  scale: number;
  ingredients: Ingredient[];
  steps: Step[];
}
/** GET /api/recipes (library rows, no ingredients/steps) */
export type RecipeListItem = Omit<Recipe, 'ingredients' | 'steps' | 'notes' | 'heads_up'>;
export interface RecipesResponse {
  recipes: RecipeListItem[];
  /** every tag in use, for the filter chips */
  tags: string[];
  /** matching rows before `limit` */
  total: number;
}
export type RecipeSort = 'recent' | 'not-had-lately' | 'alpha';
/**
 * GET /api/recipes query: q (title, tag, site, ingredient), tags (comma list, all must match), favourite=1,
 * quick=1 (total <= 30 min), sort (default recent), limit (default 200).
 * "not-had-lately": never cooked first (newest added first), then oldest last_cooked.
 */
/** POST /api/recipes ; PATCH /api/recipes/:id (every field optional; `ingredients` and `steps` replace the whole list) */
export interface RecipeInput {
  title: string;
  source_url?: string | null;
  source_site?: string | null;
  photo_key?: string | null;
  emoji?: string | null;
  servings?: number | null;
  yield_text?: string | null;
  prep_minutes?: number | null;
  cook_minutes?: number | null;
  tags?: string[];
  favourite?: boolean;
  notes?: string | null;
  /** at most 5; omitted on create = worked out from the ingredients and steps; [] = none */
  heads_up?: HeadsUpInput[];
  ingredients?: IngredientInput[];
  /** plain strings, or { text } */
  steps?: (string | { text: string })[];
}
export type PatchRecipeRequest = Partial<RecipeInput>;
/** POST /api/recipes/:id/cooked: marks (or creates) today's meal entry for this recipe as cooked, for cook mode started from the library */
export interface RecipeCookedRequest {
  date?: string;
  meal?: 'breakfast' | 'lunch' | 'dinner';
}

// ---- import and drafts ----------------------------------------------------------
export type DraftSourceType = 'url' | 'caption' | 'photo' | 'manual';
export type DraftFlag = 'guessed' | 'missing' | 'unparsed';

export interface DraftIngredient extends Omit<Ingredient, 'position' | 'id' | 'qty_text' | 'unparsed'> {
  flag?: DraftFlag;
}
export interface DraftData {
  title: string;
  servings: number | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  tags: string[];
  ingredients: DraftIngredient[];
  steps: string[];
  source_url?: string | null;
  source_site?: string | null;
  emoji?: string | null;
  yield_text?: string | null;
  /** advance prep the extractor found; empty or absent = worked out from the text when the recipe is saved */
  heads_up?: HeadsUpItem[];
  /** R2 key of a copied photo (shown at /api/drafts/:id/photo while it is a draft) */
  photo_key?: string | null;
}
export interface DraftCounts {
  read: number;
  guessed: number;
  missing: number;
  unparsed: number;
}
export interface Draft {
  id: string;
  source_type: DraftSourceType;
  status: 'pending' | 'ready' | 'saved' | 'failed';
  input_ref: string | null;
  draft: DraftData | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  /** flag totals for the review banner ("Read 9, Guessed 1, No amount 1") */
  counts: DraftCounts;
  /** only when a photo was copied */
  photo_url: string | null;
  /** set once saved */
  recipe_id: string | null;
}
/** GET /api/drafts: drafts waiting for review ("finish on any phone") */
export interface DraftsResponse {
  drafts: Draft[];
}
/** POST /api/drafts (a blank or pre-filled manual draft) */
export interface CreateDraftRequest {
  draft?: DraftData;
}
/** POST /api/import/url */
export interface ImportUrlRequest {
  url: string;
}
/** POST /api/import/caption */
export interface ImportCaptionRequest {
  text: string;
  source_url?: string;
}
/** POST /api/import/photo is multipart/form-data with a `file` field. All imports return a Draft. */
export type ImportResponse = Draft;
/** PATCH /api/drafts/:id */
export interface PatchDraftRequest {
  draft: DraftData;
}
/** POST /api/drafts/:id/save returns the new recipe */
export type SaveDraftResponse = Recipe;

/** GET /api/me/import-token: whether the signed-in member has an import token (the token itself is never returned again) */
export interface ImportTokenStatus {
  exists: boolean;
  created_at: number | null;
  last_used_at: number | null;
}
/** POST /api/me/import-token (create or regenerate): the token, shown once */
export interface ImportTokenCreated extends ImportTokenStatus {
  token: string;
  /** where an iOS Shortcut posts */
  inbox_url: string;
}
