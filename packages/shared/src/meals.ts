/** A meal with a time of day: the ones that can go on the family calendar. */
export type TimedMeal = 'breakfast' | 'lunch' | 'dinner';
/** 'other' is for a day's plans tied to no meal (a baking project). */
export type MealType = TimedMeal | 'other';

export interface MealEntry {
  id: string;
  date: string;
  meal: MealType;
  position: number;
  recipe_id: string | null;
  /** "Leftovers", "Eat out" */
  free_text: string | null;
  /** recipe title or free_text */
  title: string;
  photo_url: string | null;
  emoji: string | null;
  servings: number | null;
  /** notes and substitutions for this planned dish only; the saved recipe is untouched */
  note: string | null;
  cooked_at: number | null;
  added_by: string | null;
  total_minutes: number | null;
  /** the recipe's own servings, for the "Serves" stepper default */
  recipe_servings: number | null;
  /** recipe tags and favourite, for the card badges */
  tags: string[];
  favourite: boolean;
}
/** GET /api/meals?from=&to= */
export interface MealsResponse {
  from: string;
  to: string;
  entries: MealEntry[];
}
/** PUT /api/meals/:date/:meal ; DELETE clears */
export interface SetMealRequest {
  /** exactly one of recipe_id or free_text */
  recipe_id?: string | null;
  free_text?: string | null;
  servings?: number | null;
  /** left out: the same dish keeps its note, a different one starts without */
  note?: string | null;
  /** which dish in the slot to replace (default 0) */
  position?: number;
  /** add as a further dish after the last one instead (ignores `position`) */
  append?: boolean;
  /** "Who's adding?" member id; only a frame session may set it (a phone is always its signed-in member) */
  added_by?: string | null;
}
/** PATCH /api/meals/:id */
export interface PatchMealRequest {
  servings?: number | null;
  /** null or blank removes it */
  note?: string | null;
}
/** DELETE /api/meals/:date/:meal?position=N clears one dish, or the whole slot without `position` */
export interface DeleteMealResponse {
  deleted: number;
}
/** POST /api/meals/move: drag and drop on the Meals screen. One atomic change, undone by the mirror call. */
export interface MoveMealRequest {
  /** `id` (recommended): the dish's entry id, so a retried request can't move a different dish */
  from: { date: string; meal: MealType; position: number; id?: string };
  /** `position` (move: insert there, default last; swap: the dish to trade with, default 0) */
  to: { date: string; meal: MealType; position?: number };
  mode: 'move' | 'swap';
}
export interface MoveMealResponse {
  /** what was done: a swap with an empty slot is a move, the same spot is a noop */
  mode: 'move' | 'swap' | 'noop';
  /** the dragged dish where it landed */
  entry: MealEntry;
  /** swap only: the dish that took the dragged dish's place */
  other: MealEntry | null;
}
/** POST /api/meals/:id/cooked */
export interface MarkCookedRequest {
  cooked: boolean;
}

// ---- groceries and pantry -------------------------------------------------------------
/** POST /api/groceries/preview: exactly one of recipe_id or week */
export interface GroceryPreviewRequest {
  recipe_id?: string;
  /** Monday 'YYYY-MM-DD' of the week to shop for */
  week?: string;
  servings?: number;
  /** meal entry ids to leave out (week mode); `exclude` is accepted as an alias */
  excluded_entry_ids?: string[];
}
export interface GroceryLine {
  /** stable key for the line (item|unit) */
  key: string;
  item: string;
  unit: string | null;
  qty: number | null;
  /** "Onions ×3", "Flour 500 g", or the line as written when unparsed */
  title: string;
  /** "×3" / "500 g" / "1½ lb", null without a quantity */
  qty_text: string | null;
  /** the line could not be parsed; kept as written */
  unparsed: boolean;
  /** recipe titles */
  for: string[];
  pantry: boolean;
  on_list: boolean;
  /** the list item it matched, as titled on the list (null when not on the list) */
  on_list_as: string | null;
  /** the matching list item is already ticked off ("in the cart") */
  in_cart: boolean;
  /** default tick state: false for pantry and already-on-list */
  checked: boolean;
}
/** The meals a preview was built from (the "Shop for the week" toggles) */
export interface GroceryPreviewMeal {
  entry_id: string;
  recipe_id: string;
  date: string;
  meal: MealType;
  title: string;
  emoji: string | null;
  photo_url: string | null;
  servings: number | null;
  included: boolean;
}
export interface GroceryPreviewResponse {
  lines: GroceryLine[];
  /** week mode: every planned recipe in the week, with `included` false for excluded ones; empty in recipe mode */
  meals: GroceryPreviewMeal[];
  /** the Tasks list the lines will go to */
  list_id: string;
}
/** POST /api/groceries/add */
export interface GroceryAddRequest {
  lines: (Pick<GroceryLine, 'title' | 'for'> & {
    /** add even if the list already has this item (the user ticked an "already on your list" row) */
    keep?: boolean;
  })[];
}
export interface GroceryAddResponse {
  added: number;
  /** lines left out because the list already had them */
  skipped: number;
}
/** GET/PUT /api/pantry */
export interface PantryResponse {
  items: string[];
}
/** PUT /api/pantry replaces the whole list */
export interface PutPantryRequest {
  items: string[];
}
