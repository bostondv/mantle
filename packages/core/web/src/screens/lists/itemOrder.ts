// Moving an item within its section (open or ticked) and level (top level, or under one parent), the same rule the Worker
// applies (worker lists/items.ts moveItem): the item takes a position between its new neighbours, or the level's section is
// renumbered when they have no room.
import type { TaskItem } from '@fd/shared';

const byOrder = (a: TaskItem, b: TaskItem) => a.position - b.position || (a.created_at ?? 0) - (b.created_at ?? 0) || (a.id < b.id ? -1 : 1);

/**
 * The items with `id` put under `parent` (undefined = where it is, null = top level) right after the sibling `after` of its
 * section (null = first; undefined = the end of the level, or right after its old parent when it goes to top level), positions
 * updated. `items` is any order.
 */
export function placedUnder(items: TaskItem[], id: string, after: string | null | undefined, parent: string | null | undefined): TaskItem[] {
  const item = items.find((i) => i.id === id);
  if (!item) return items;
  const oldParent = item.parent_id ?? null;
  const toParent = parent === undefined ? oldParent : parent;
  let afterId = after;
  if (afterId) {
    // lenient like the Worker: the parent itself means first; a subtask while going to top level means after its family
    const a = items.find((i) => i.id === afterId);
    if (!a) return items;
    if (a.id === toParent) afterId = null;
    else if (!toParent && a.parent_id) afterId = a.parent_id;
    else if ((a.parent_id ?? null) !== toParent) return items;
    if (afterId === id) return items;
  }
  const level = items.filter((i) => (i.parent_id ?? null) === toParent && i.id !== id).sort(byOrder);
  let section: TaskItem[];
  let at: number;
  if (afterId !== undefined && after !== undefined) {
    section = level.filter((i) => i.completed === item.completed);
    const i = afterId === null ? -1 : section.findIndex((s) => s.id === afterId);
    if (afterId !== null && i < 0) return items;
    at = i + 1;
  } else {
    section = level;
    const out = toParent === null && oldParent !== null ? level.findIndex((s) => s.id === oldParent) : -1;
    at = out >= 0 ? out + 1 : level.length;
  }
  const prev = section[at - 1];
  const next = section[at];
  const position = prev && next ? (prev.position + next.position) / 2 : prev ? prev.position + 1 : next ? next.position - 1 : item.position;
  const crowded = (prev && position <= prev.position + 1e-6) || (next && position >= next.position - 1e-6);
  const reparent = (i: TaskItem): TaskItem => (toParent === oldParent ? i : { ...i, parent_id: toParent });
  if (!crowded) return items.map((i) => (i.id === id ? reparent({ ...i, position }) : i));
  const order = [...section];
  order.splice(at, 0, item);
  const base = Math.min(...order.map((i) => i.position));
  const pos = new Map(order.map((i, n) => [i.id, base + n]));
  return items.map((i) => (pos.has(i.id) ? (i.id === id ? reparent({ ...i, position: pos.get(i.id)! }) : { ...i, position: pos.get(i.id)! }) : i));
}

/** The items with `id` put right after `after` (null = first) in its section, positions updated. `items` is any order. */
export const placed = (items: TaskItem[], id: string, after: string | null): TaskItem[] => placedUnder(items, id, after, undefined);
