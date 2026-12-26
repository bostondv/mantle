// Item writes shared by a list's panel, the Starred view and the task sheet. Every write is optimistic on the item's list,
// on Starred (when it is cached) and on the lists counts, and rolls back with a toast if the request finally fails.
import type { ListResponse, ListsResponse, PatchItemRequest, PatchItemResponse, StarredResponse, TaskItem } from '@fd/shared';
import { toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, peek, refresh, refreshPrefix, setData } from '../../data.ts';
import { triggerHaptic } from '../../native.ts';
import { LISTS, listPath } from './addItem.ts';
import { placed, placedUnder } from './itemOrder.ts';

export const STARRED = '/api/lists/starred';
export const itemPath = (listId: string, itemId: string) => `${listPath(listId)}/items/${encodeURIComponent(itemId)}`;

type Fn = (items: TaskItem[]) => TaskItem[];
const FAILED = 'Couldn’t save that change. Check the connection and try again.';

/** Optimistic change to a list's cached items (and Starred's), then the request; refreshes on success. */
export function change(
  listId: string,
  apply: Fn,
  request: () => Promise<unknown>,
  failed = FAILED,
  opts: { onFail?: () => void; starred?: Fn; starDelta?: number } = {},
) {
  const base = listPath(listId);
  return mutate<unknown, ListResponse | StarredResponse | ListsResponse>({
    onFail: opts.onFail,
    optimistic: {
      [base]: (cur) => (cur && { ...cur, items: apply((cur as ListResponse).items) }) as ListResponse,
      [STARRED]: (cur) => (cur && { ...cur, items: (opts.starred ?? apply)((cur as StarredResponse).items) }) as StarredResponse,
      ...(opts.starDelta
        ? { [LISTS]: (cur) => (cur && { ...cur, starred_count: Math.max(0, (cur as ListsResponse).starred_count + opts.starDelta!) }) as ListsResponse }
        : {}),
    },
    request,
    invalidate: [base, STARRED, LISTS],
  })
    // dated to-dos also show on Today and in the calendar views (when they are cached): keep them in step
    .then(() => Promise.all([refreshPrefix('/api/lists/due'), refreshPrefix('/api/today')]))
    .catch(() => toast(failed, { kind: 'error' }));
}

/** A PATCH on one item, shown at once on every cache that holds it. A ticked or unstarred item leaves Starred. */
export function patchItem(item: TaskItem, patch: PatchItemRequest, failed?: string) {
  const { list_id: _move, ...fields } = patch;
  const leavesStarred = fields.completed === true || fields.starred === false;
  const counted = (starred?: boolean, completed?: boolean) => (starred && !completed ? 1 : 0);
  const starDelta = counted(fields.starred ?? item.starred, fields.completed ?? item.completed) - counted(item.starred, item.completed);
  return change(
    item.list_id,
    (list) => list.map((i) => (i.id === item.id ? { ...i, ...fields } : i)),
    () => api.patch(itemPath(item.list_id, item.id), patch),
    failed,
    {
      starred: (list) => (leavesStarred ? list.filter((i) => i.id !== item.id) : list.map((i) => (i.id === item.id ? { ...i, ...fields } : i))),
      starDelta,
    },
  );
}

/** Ticks or unticks an item. Ticking a parent ticks its open subtasks with it (shown at once) and offers Undo for the lot. */
export function tickItem(item: TaskItem, completed: boolean, failed?: string) {
  triggerHaptic(completed ? 'success' : 'light');
  const open = (item.subtask_total ?? 0) - (item.subtask_done ?? 0);
  if (!completed || item.parent_id || open <= 0) return patchItem(item, { completed }, failed);
  let ticked: string[] = [];
  return change(
    item.list_id,
    (list) => list.map((i) => (i.id === item.id || (i.parent_id === item.id && !i.completed) ? { ...i, completed: true } : i)),
    async () => {
      const r = await api.patch<PatchItemResponse>(itemPath(item.list_id, item.id), { completed: true });
      ticked = r.completed_subtask_ids ?? [];
      return r;
    },
    failed,
    { starred: (list) => list.filter((i) => i.id !== item.id && i.parent_id !== item.id), starDelta: item.starred ? -1 : 0 },
  ).then(() => {
    if (!ticked.length) return;
    const ids = ticked;
    toast(`Ticked ${item.title} and ${ids.length === 1 ? '1 subtask' : `${ids.length} subtasks`}`, {
      action: {
        label: 'Undo',
        onClick: () =>
          void change(
            item.list_id,
            (list) => list.map((i) => (i.id === item.id || ids.includes(i.id) ? { ...i, completed: false } : i)),
            () => Promise.all([item.id, ...ids].map((id) => api.patch(itemPath(item.list_id, id), { completed: false }))),
            'Couldn’t undo that. Check the connection and try again.',
            { starDelta: item.starred ? 1 : 0 },
          ),
      },
    });
  });
}

export function removeItem(item: TaskItem) {
  return change(
    item.list_id,
    // a parent takes its subtasks with it
    (list) => list.filter((i) => i.id !== item.id && i.parent_id !== item.id),
    () => api.del(itemPath(item.list_id, item.id)),
    'Couldn’t delete that item. Check the connection and try again.',
    { starDelta: item.starred && !item.completed ? -1 : 0 },
  );
}

/**
 * Moves an item to another list (PATCH list_id). It lands first in the target, possibly under a new id; every cache is
 * updated to match once the server answers. Resolves to the moved item, or null when the move failed.
 */
export async function moveToList(item: TaskItem, to: string): Promise<TaskItem | null> {
  if (to === item.list_id) return item;
  const from = listPath(item.list_id);
  const target = listPath(to);
  try {
    const moved = await mutate<TaskItem, ListResponse | StarredResponse>({
      optimistic: {
        [from]: (cur) => (cur && { ...cur, items: (cur as ListResponse).items.filter((i) => i.id !== item.id) }) as ListResponse,
        [target]: (cur) =>
          (cur && {
            ...cur,
            items: [{ ...item, list_id: to, position: Math.min(1, ...(cur as ListResponse).items.map((i) => i.position)) - 1 }, ...(cur as ListResponse).items],
          }) as ListResponse,
        [STARRED]: (cur) => (cur && { ...cur, items: (cur as StarredResponse).items.map((i) => (i.id === item.id ? { ...i, list_id: to } : i)) }) as StarredResponse,
      },
      request: () => api.patch<TaskItem>(itemPath(item.list_id, item.id), { list_id: to }),
      invalidate: [],
    });
    if (moved.id !== item.id) {
      // the old id is gone: put the real item where the optimistic copy is
      const swap = (items: TaskItem[]) => items.map((i) => (i.id === item.id ? { ...i, ...moved } : i));
      const t = peek<ListResponse>(target);
      if (t) setData<ListResponse>(target, { ...t, items: swap(t.items) });
      const s = peek<StarredResponse>(STARRED);
      if (s) setData<StarredResponse>(STARRED, { ...s, items: swap(s.items) });
    }
    void Promise.all([refresh(from), refresh(target), refresh(STARRED), refresh(LISTS)]);
    return moved;
  } catch {
    toast('Couldn’t move that task. Check the connection and try again.', { kind: 'error' });
    return null;
  }
}

/**
 * Makes an item a subtask of `parentId` (PATCH parent_id: it goes to the end of that task's subtasks), or top level with null
 * (right after its old parent's subtasks). Shown at once, rolled back with a toast if the request fails.
 */
export function reparent(item: TaskItem, parentId: string | null) {
  return change(
    item.list_id,
    (list) => placedUnder(list, item.id, undefined, parentId),
    () => api.patch(itemPath(item.list_id, item.id), { parent_id: parentId }),
    'Couldn’t move that task. Check the connection and try again.',
    { starred: (list) => list },
  );
}

/** Puts a subtask right after its sibling `after` (null = first) among its parent's subtasks of the same section. */
export function reorderSubtask(item: TaskItem, after: string | null) {
  return change(
    item.list_id,
    (list) => placed(list, item.id, after),
    () => api.post(`${itemPath(item.list_id, item.id)}/move`, { after }),
    'Couldn’t save the new order. Check the connection and try again.',
    { starred: (list) => list },
  );
}
