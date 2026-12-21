import type { ChoreMirrorInfo } from './chores.ts';

export type ListKind = 'shopping' | 'todo';
export type ListSort = 'manual' | 'due' | 'aisle';
/**
 * Store aisles for shopping lists sorted 'aisle'. A fixed set. Default walking order is the order listed here, with
 * 'other' always last (packages/core/worker/src/lists/aisles.ts, packages/core/web/src/screens/lists/aisles.ts hold the metadata).
 */
export type AisleId =
  | 'produce'
  | 'bakery'
  | 'meat'
  | 'deli'
  | 'dairy'
  | 'frozen'
  | 'pantry'
  | 'snacks'
  | 'drinks'
  | 'household'
  | 'personal'
  | 'other';

/** One list as the Lists screen and the grocery setting see it. The household's grocery list is always 'shopping'. */
export interface TaskListInfo {
  id: string;
  title: string;
  kind: ListKind;
  color: string | null;
  emoji: string | null;
  sort: ListSort;
  /** shopping lists sorted 'aisle': the order of the aisles, a permutation of every AisleId with 'other' last. null = default. */
  aisle_order: AisleId[] | null;
  open_count: number;
}
/** GET /api/lists */
export interface ListsResponse {
  lists: TaskListInfo[];
  /** open starred items across live to-do lists */
  starred_count: number;
}

/**
 * An item. Ticked items come after the open ones. `due` is only set on items that came from Google Tasks chores; app
 * items have none.
 */
export interface TaskItem {
  id: string;
  list_id: string;
  title: string;
  notes?: string | null;
  /** 'YYYY-MM-DD'. App items on any list; shown only on to-do lists. */
  due?: string | null;
  starred?: boolean;
  /** Shopping lists: the aisle the item is filed under (placed from its name, or the household's correction). Never null there; absent on to-do lists. */
  aisle?: AisleId;
  completed: boolean;
  position: number;
  /** Epoch ms. The API always sends it; it breaks ties in the order after position. */
  created_at?: number;
  /** Subtasks: the id of the parent item (one level only). Absent = a top-level task. */
  parent_id?: string | null;
  /** On a parent (a task with subtasks): how many live subtasks it has and how many are ticked. Absent on other items. */
  subtask_total?: number;
  subtask_done?: number;
  /**
   * By-aisle view only: a subtask whose parent sits in Other is filed by its own name, away from its parent, and carries the
   * parent's title for a label. The row is shown flat (no indent).
   */
  parent_title?: string;
}
/** GET /api/lists/:id */
export interface ListResponse {
  list: TaskListInfo;
  items: TaskItem[];
}
/** The Google Tasks writes the chores mirror and the Tasks provider make (providers/types.ts). Not an app request. */
export interface AddTaskRequest {
  title: string;
  notes?: string;
  due?: string;
}
/** The Google Tasks writes the chores mirror and the Tasks provider make (providers/types.ts). Not an app request. */
export interface PatchTaskRequest {
  title?: string;
  notes?: string | null;
  due?: string | null;
  completed?: boolean;
}
/** POST /api/lists */
export interface CreateListRequest {
  title: string;
  kind: ListKind;
  emoji?: string | null;
  color?: string | null;
}
/** PATCH /api/lists/:id: rename, kind, emoji and colour. DELETE /api/lists/:id archives the list (and unlinks its syncs). */
export type PatchListRequest = Partial<CreateListRequest> & { sort?: ListSort; aisle_order?: AisleId[] | null };
/** PUT /api/lists/order: every live list's id, in the new order. */
export interface ReorderListsRequest {
  ids: string[];
}
/**
 * POST /api/lists/:id/items/:itemId/move: one drop. `parent_id` is the new parent (null = top level; omitted = unchanged);
 * `after` is the sibling it goes right after at that level (an item of the same section: open or ticked; null = first;
 * omitted = the end of the level, or for an outdent right after the old parent's subtasks). At least one of the two.
 */
export interface MoveItemRequest {
  after?: string | null;
  parent_id?: string | null;
}
/** POST /api/lists/:id/items */
export interface AddItemRequest {
  title: string;
  /** add as a subtask of this top-level item (at the end of its subtasks) */
  parent_id?: string;
  /** add as a top-level item right after this item of the list (an open one; after a subtask: after its parent's family). Not with parent_id. */
  after_id?: string;
  notes?: string;
  due?: string | null;
  starred?: boolean;
}
/** POST /api/lists/:id/items/bulk: one contiguous block of open top-level items, in the order given. */
export interface BulkAddItemsRequest {
  /** 1 to 100 titles, each trimmed and 1 to 200 characters */
  titles: string[];
  /** the block goes right after this open item of the list; omitted = at the top of the list */
  after_id?: string;
}
/** The response to POST /api/lists/:id/items/bulk: the new items, in the order given. */
export interface BulkAddItemsResponse {
  items: TaskItem[];
}
/** PATCH /api/lists/:id/items/:itemId */
export interface PatchItemRequest {
  title?: string;
  notes?: string | null;
  completed?: boolean;
  due?: string | null;
  starred?: boolean;
  /** file the item under another aisle (shopping lists). The household remembers it for this item's name, on every shopping list. */
  aisle?: AisleId;
  /** move to another live list: the item lands first in that list and the response carries its (possibly new) id */
  list_id?: string;
  /** subtask of this top-level task of the same list (appended to its subtasks); null = top level (right after the old parent's subtasks) */
  parent_id?: string | null;
}
/** The response to PATCH /api/lists/:id/items/:itemId: the item, plus the subtasks that ticking a parent ticked with it (for Undo). */
export interface PatchItemResponse extends TaskItem {
  completed_subtask_ids?: string[];
}
/** GET /api/lists/starred: open starred items of every live to-do list, grouped by the client in list order. */
export interface StarredResponse {
  items: TaskItem[];
}
/** A dated to-do with its list, for the Calendar and Today. */
export interface DueTask extends TaskItem {
  list_title: string;
  list_emoji: string | null;
  list_color: string | null;
}
/** GET /api/lists/due?from&to[&overdue=1]: dated items of live to-do lists (the grocery list excluded), open and ticked, by due date; `overdue` adds open items due before `from`. */
export interface DueTasksResponse {
  items: DueTask[];
}
/** POST /api/lists/:id/clear: how many ticked items were removed. */
export interface ClearCompletedResponse {
  removed: number;
}

/** One adult's binding of an app list to one of their Google Tasks lists (lists/syncs.ts). */
export interface ListSyncInfo {
  list_id: string;
  member_id: string;
  member_name: string;
  google_list_id: string;
  status: 'active' | 'paused' | 'error';
  /** why the binding stopped, when status is 'error' */
  error: string | null;
  /** epoch ms of the last pass, or null before the first */
  last_pulled_at: number | null;
}
/** GET /api/lists/:id/syncs: every adult's binding of the list. */
export interface ListSyncsResponse {
  syncs: ListSyncInfo[];
}
/** PUT /api/lists/:id/syncs/me: bind an existing Google list, or create one named after the app list. */
export type BindListRequest = { google_list_id: string } | { create: true };

/** One of the caller's own list bindings, for Settings. */
export interface MyListSync {
  list_id: string;
  title: string;
  google_list_id: string;
  status: 'active' | 'paused' | 'error';
  error: string | null;
  last_pulled_at: number | null;
}
/** GET /api/me/syncs: the caller's list bindings and "My chores to my Tasks" (null when off). */
export interface MySyncsResponse {
  lists: MyListSync[];
  chores: ChoreMirrorInfo | null;
}

/** Why an item is suggested for a shopping list (GET /api/lists/:id/suggestions). */
export type SuggestionReason =
  | 'due' // bought on this list about every N days, and that long has passed
  | 'often' // added to this list many times
  | 'recent' // bought on this list lately, not on it now
  | 'meal' // an ingredient of a meal planned in the next week (grocery list only), not in the pantry staples
  | 'starter'; // a common item for a list with this name (new lists with little history)

export interface Suggestion {
  title: string;
  reason: SuggestionReason;
  /** Short, user-facing: "Every ~2 weeks", "For Thu: Chicken tacos", "Often on this list", "Bought 3 days ago", "Common at Costco". */
  detail: string;
}

export interface SuggestionsResponse {
  /** Best first, at most 12, none already open on the list, no two with the same normalised title. */
  suggestions: Suggestion[];
}
