// "By aisle" for shopping lists (design/mocks/lists-aisles.html): the aisle metadata, the order the aisles show in, grouping the
// open items under them, and the per-device collapsed state. Pure helpers (no signals, no DOM) except the collapse storage.
// The Worker places each item (TaskItem.aisle); an item with none yet (an optimistic add) is filed under Other until its answer.
import type { AisleId, TaskItem } from '@fd/shared';

export const AISLES: Record<AisleId, { label: string; emoji: string }> = {
  produce: { label: 'Produce', emoji: '🥬' },
  bakery: { label: 'Bakery', emoji: '🥖' },
  meat: { label: 'Meat & seafood', emoji: '🥩' },
  deli: { label: 'Deli', emoji: '🥪' },
  dairy: { label: 'Dairy & eggs', emoji: '🧀' },
  frozen: { label: 'Frozen', emoji: '🧊' },
  pantry: { label: 'Pantry', emoji: '🥫' },
  snacks: { label: 'Snacks', emoji: '🍿' },
  drinks: { label: 'Drinks', emoji: '🥤' },
  household: { label: 'Household', emoji: '🧻' },
  personal: { label: 'Personal care', emoji: '🧴' },
  other: { label: 'Other', emoji: '🛒' },
};

/** Typical store order. 'other' is always last and never moves. */
export const DEFAULT_ORDER: AisleId[] = ['produce', 'bakery', 'meat', 'deli', 'dairy', 'frozen', 'pantry', 'snacks', 'drinks', 'household', 'personal', 'other'];

/** A list's saved order made whole: unknown ids dropped, aisles it lacks added in default order, 'other' last. */
export function effectiveOrder(saved: AisleId[] | null | undefined): AisleId[] {
  const seen = new Set<AisleId>();
  const out: AisleId[] = [];
  for (const id of [...(saved ?? []), ...DEFAULT_ORDER]) {
    if (id === 'other' || !(id in AISLES) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return [...out, 'other'];
}

export const aisleOf = (item: TaskItem): AisleId => item.aisle ?? 'other';

/**
 * The aisle each row sits under in `items` (in tree order): a subtask shown under its parent follows the parent's aisle, whatever
 * its own name says; every other row (a top-level item, a flattened subtask) is filed by its own.
 */
export function rowAisles(items: TaskItem[]): Map<string, AisleId> {
  const out = new Map<string, AisleId>();
  let fam: AisleId = 'other';
  for (const item of items) {
    const kid = !!item.parent_id && !item.parent_title;
    if (!kid) fam = aisleOf(item);
    out.set(item.id, kid ? fam : aisleOf(item));
  }
  return out;
}

export interface AisleGroup {
  aisle: AisleId;
  items: TaskItem[];
}

/**
 * `items` (already in the list's own order) grouped under their aisles in `order`, each group keeping that order. Empty aisles
 * are left out unless `keepEmpty` (shown while an item is dragged, so it can be dropped into any aisle).
 */
export function groupByAisle(items: TaskItem[], order: AisleId[] | null | undefined, keepEmpty = false): AisleGroup[] {
  const by = new Map<AisleId, TaskItem[]>();
  const of = rowAisles(items);
  for (const item of items) {
    const a = of.get(item.id)!;
    const list = by.get(a);
    if (list) list.push(item);
    else by.set(a, [item]);
  }
  return effectiveOrder(order)
    .map((aisle) => ({ aisle, items: by.get(aisle) ?? [] }))
    .filter((g) => keepEmpty || g.items.length > 0);
}

/**
 * The full order with `id` moved to sit right before `before` (null = after every other movable aisle, i.e. just before
 * 'other'). 'other' stays last. Returns the full permutation to send as aisle_order.
 */
export function moveAisle(order: AisleId[], id: AisleId, before: AisleId | null): AisleId[] {
  if (id === 'other') return order;
  const rest = effectiveOrder(order).filter((a) => a !== id);
  const at = before === null || before === 'other' ? rest.length - 1 : rest.indexOf(before);
  rest.splice(at < 0 ? rest.length - 1 : at, 0, id);
  return rest;
}

export const sameOrder = (a: AisleId[], b: AisleId[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The `after` of a move that puts an item at index `to` among `aisleRows` (the aisle's open items without the moved one, in
 * order). `open` is every open item of the list in order, also without the moved one. Positions are shared with My order, so the
 * first spot of an aisle is "right after whatever precedes the aisle's first item" (null = first of the list). Undefined when the
 * aisle is empty: the item keeps its position.
 */
export function afterFor(open: TaskItem[], aisleRows: TaskItem[], to: number): string | null | undefined {
  if (to > 0) return aisleRows[to - 1]?.id;
  const first = aisleRows[0];
  if (!first) return undefined;
  const at = open.findIndex((i) => i.id === first.id);
  return at > 0 ? open[at - 1]!.id : null;
}

// ---- per-device collapsed aisles (localStorage; never required)
const key = (listId: string) => `fd.aisles.collapsed.${listId}`;

export function loadCollapsed(listId: string): Set<AisleId> {
  try {
    const raw = localStorage.getItem(key(listId));
    const v: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(v) ? (v.filter((x) => typeof x === 'string' && x in AISLES) as AisleId[]) : []);
  } catch {
    return new Set();
  }
}

export function saveCollapsed(listId: string, set: Set<AisleId>) {
  try {
    localStorage.setItem(key(listId), JSON.stringify([...set]));
  } catch {
    // private mode or blocked storage: the state just lives for this visit
  }
}
