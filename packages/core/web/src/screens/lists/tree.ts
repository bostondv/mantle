// Subtasks on the client (docs/design/subtasks.md): one level under a parent. The list is a tree shown flat: every top-level
// item is followed by its subtasks. These helpers mirror the Worker's lists/store.ts orderItems so an optimistic change lands
// where the server will put it, split the tree into the open and the ticked sections, keep which parents are folded on this
// device, and turn a drag (a gap plus a sideways slide) into one move request. Pure (no signals, no DOM) except the storage.
import type { AisleId, ListSort, TaskItem } from '@fd/shared';
import { effectiveOrder } from './aisles.ts';
import { byOrder } from './todo.ts';

/** A subtask shown under its parent (indented). */
export const isKid = (i: TaskItem) => !!i.parent_id && !i.parent_title;
/** By aisle: a subtask whose parent sits in Other, shown on its own with the parent's name as a label (no indent). */
export const isFlat = (i: TaskItem) => !!i.parent_title;
export const isParent = (i: TaskItem) => (i.subtask_total ?? 0) > 0;

interface Unit {
  head: TaskItem;
  rows: TaskItem[];
  open: boolean;
}

/**
 * `items` (any order) as the tree for a sort, the same order the Worker sends: top level by position (or by its own date, else
 * the earliest among its subtasks, for 'due'; or by the parent's aisle for 'aisle'), each followed by its subtasks (open, then
 * ticked), open families before ticked ones. Parents get subtask_total / subtask_done. In the aisle view a parent that sits in
 * Other is flattened: its subtasks become rows of their own, filed by their own names, with `parent_title`. A subtask whose
 * parent is not in `items` is top level.
 */
export function orderTree(items: TaskItem[], sort: ListSort, aisleOrder: AisleId[] | null | undefined): TaskItem[] {
  const clean = items.map((i) => {
    if (i.parent_title === undefined && i.subtask_total === undefined && i.subtask_done === undefined) return i;
    const { parent_title: _t, subtask_total: _n, subtask_done: _d, ...rest } = i;
    return rest as TaskItem;
  });
  const topIds = new Set(clean.filter((i) => !i.parent_id).map((i) => i.id));
  const subsOf = new Map<string, TaskItem[]>();
  const tops: TaskItem[] = [];
  for (const i of clean) {
    if (i.parent_id && topIds.has(i.parent_id)) subsOf.set(i.parent_id, [...(subsOf.get(i.parent_id) ?? []), i]);
    else tops.push(i.parent_id ? { ...i, parent_id: null } : i);
  }
  const byAisle = sort === 'aisle' && tops.some((t) => t.aisle);
  const units: Unit[] = [];
  for (const t of tops) {
    const subs = (subsOf.get(t.id) ?? []).sort(byOrder);
    const parent = subs.length ? { ...t, subtask_total: subs.length, subtask_done: subs.filter((s) => s.completed).length } : t;
    if (byAisle && subs.length && (t.aisle ?? 'other') === 'other') {
      units.push({ head: parent, rows: [parent], open: !t.completed });
      for (const s of subs) units.push({ head: s, rows: [{ ...s, parent_title: t.title }], open: !s.completed });
      continue;
    }
    const shown = [...subs.filter((s) => !s.completed), ...subs.filter((s) => s.completed)];
    units.push({ head: parent, rows: [parent, ...shown], open: !t.completed || subs.some((s) => !s.completed) });
  }
  const dateOf = (u: Unit): string | null => {
    const dates = u.rows.map((r) => r.due).filter((d): d is string => !!d);
    return u.head.due ?? (dates.length ? dates.reduce((m, d) => (d < m ? d : m)) : null);
  };
  const order = effectiveOrder(aisleOrder);
  const rank = (u: Unit) => (byAisle ? order.indexOf(u.head.aisle ?? 'other') : 0);
  const cmp = (a: Unit, b: Unit): number => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (byAisle) {
      const r = rank(a) - rank(b);
      if (r) return r;
    } else if (sort === 'due') {
      const da = dateOf(a);
      const db = dateOf(b);
      if (da !== db) return da === null ? 1 : db === null ? -1 : da < db ? -1 : 1;
    }
    return byOrder(a.head, b.head);
  };
  return units.sort(cmp).flatMap((u) => u.rows);
}

/** The ordered tree split into the open section and the ticked one. A family is open while its parent or any subtask is unticked. */
export function splitFamilies(ordered: TaskItem[]): { open: TaskItem[]; done: TaskItem[] } {
  const open: TaskItem[] = [];
  const done: TaskItem[] = [];
  for (let i = 0; i < ordered.length; ) {
    let j = i + 1;
    while (j < ordered.length && isKid(ordered[j]!)) j++;
    const unit = ordered.slice(i, j);
    (!unit[0]!.completed || unit.slice(1).some((k) => !k.completed) ? open : done).push(...unit);
    i = j;
  }
  return { open, done };
}

// ---- per-device folded parents (localStorage; never required), like the collapsed aisles
const key = (listId: string) => `fd.subtasks.collapsed.${listId}`;

export function loadFolded(listId: string): Set<string> {
  try {
    const raw = localStorage.getItem(key(listId));
    const v: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveFolded(listId: string, set: Set<string>) {
  try {
    localStorage.setItem(key(listId), JSON.stringify([...set]));
  } catch {
    // private mode or blocked storage: the state just lives for this visit
  }
}

// ---- drag: a gap plus a sideways slide

/** The sideways slide, from the pickup point, that means indent (right) or outdent (left). */
export const SLIDE = 28;

/** One rendered row of the section a drag happens in. */
export interface DropRow {
  id: string;
  /** top level, a subtask under its parent, or a flat row (an aisle-view subtask, a row of the cart): never a parent or a place for one */
  kind: 'top' | 'kid' | 'flat';
  parent: string | null;
  completed: boolean;
  /** has subtasks (so it cannot become one) */
  parentOf: boolean;
  /** this row has subtasks that are not on screen (folded) */
  hiddenKids: boolean;
}

/** Where a drop lands: the line sits under row `above` (null = at the very top of the section), at `depth`; and the request. */
export interface Drop {
  above: string | null;
  depth: 0 | 1;
  /** the new parent (null = top level) */
  parent: string | null;
  /** the sibling it goes right after at that level (null = first, undefined = the end of the level) */
  after: string | null | undefined;
  /** the name for the tip when the depth is 1 */
  parentRow: DropRow | null;
}

/**
 * The drop of `self` for a pointer over gap `gap` of `rows` (the section's rendered rows in order; the dragged one is among them
 * unless it comes from another section, its subtasks are not: they are folded into it) and a slide of `dx` pixels from the pickup point. `nest` is false when the dragged item
 * cannot become a subtask (it has subtasks, or it is a flat row). Null when dropping there changes nothing.
 * The depth follows the slide (right = 1, left = 0, within SLIDE of the pickup = the item's own), and is clamped to what the
 * gap allows: inside a family only a subtask fits, under a flat row or at the top nothing nests.
 */
export function dropAt(rows: DropRow[], self: DropRow, gap: number, dx: number, nest: boolean): Drop | null {
  const me = self;
  const from = rows.findIndex((r) => r.id === self.id);
  const rest = rows.filter((r) => r.id !== self.id);
  const g = gap - (from >= 0 && from < gap ? 1 : 0);
  const above = rest[g - 1] ?? null;
  const below = rest[g] ?? null;
  // inside a family (the row below is a subtask and there is a row above): only a subtask fits
  const inside = !!below && below.kind === 'kid' && !!above;
  const parentRow = above ? (above.kind === 'kid' ? (rest.find((r) => r.id === above.parent) ?? null) : above.kind === 'top' ? above : null) : null;
  const parentId = above ? (above.kind === 'kid' ? above.parent : above.kind === 'top' ? above.id : null) : null;
  const canKid = nest && !!parentId;
  const wants = dx > SLIDE ? 1 : dx < -SLIDE ? 0 : me.kind === 'kid' ? 1 : 0;
  const depth: 0 | 1 = inside ? 1 : wants === 1 && canKid ? 1 : 0;
  if (inside && !canKid) return null; // a drop into the middle of a family that the item cannot join
  // the siblings it can sit after: same level, same section (open or ticked), nearest above the gap
  let after: string | null | undefined = null;
  let parent: string | null = null;
  if (depth === 1) {
    parent = parentId;
    const sib = [...rest.slice(0, g)].reverse().find((r) => r.kind === 'kid' && r.parent === parent && r.completed === me.completed);
    const first = rest.slice(0, g).find((r) => r.id === parent);
    // under a parent whose subtasks are folded (not on screen): the end of its subtasks; otherwise after the sibling above, or first
    after = sib ? sib.id : first?.hiddenKids ? undefined : null;
  } else {
    const sib = [...rest.slice(0, g)].reverse().find((r) => r.kind === 'top' && r.completed === me.completed);
    after = sib ? sib.id : null;
  }
  // no change: same place at the same depth under the same parent
  const sameSpot = from >= 0 && from === g && depth === (me.kind === 'kid' ? 1 : 0) && parent === me.parent;
  return sameSpot ? null : { above: above?.id ?? null, depth, parent, after, parentRow: depth === 1 ? parentRow : null };
}
