// Adds an item to a list: shown at once (an optimistic row), saved with retries, and kept as a "Not saved" row (unsaved.ts)
// if the server never takes it. Used by the list's own add field, the Add item sheet (shopping) and the Add task sheet.
import type { ListResponse, ListsResponse, StarredResponse, TaskItem } from '@fd/shared';
import { toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, peek } from '../../data.ts';
import { dropUnsaved, keepUnsaved, settleUnsaved } from './unsaved.ts';

export const LISTS = '/api/lists';
export const listPath = (id: string) => `/api/lists/${encodeURIComponent(id)}`;
const STARRED = '/api/lists/starred';
export const FAILED = "Couldn’t add that item. It’s kept on the list: tap it to try again.";

/** What a to-do task can carry besides its title. */
export interface ItemExtras {
  notes?: string;
  due?: string | null;
  starred?: boolean;
  /** a subtask of this top-level task (added at the end of its subtasks) */
  parent_id?: string;
}

/** Ids for optimistic adds. The real item replaces it when the list refreshes after the POST. */
let tmpSeq = 0;

/** Resolves when the request has settled (saved or failed and kept), for callers that refresh something afterwards. */
export function addItem(listId: string, title: string, extra: ItemExtras = {}): Promise<void> {
  const base = listPath(listId);
  const body = { title, ...extra };
  if (!peek<ListResponse>(base)) {
    // The list hasn't loaded (offline on arrival, or still fetching), so there is no cached list to add an optimistic
    // row to. The text goes on screen as a kept row at once and is removed only when the server has it.
    const kept = keepUnsaved(listId, title, true, extra.parent_id);
    return mutate({ request: () => api.post(`${base}/items`, body), invalidate: [base, LISTS, STARRED] }).then(
      () => dropUnsaved(kept.id),
      () => {
        settleUnsaved(kept.id);
        toast(FAILED, { kind: 'error' });
      },
    );
  }
  const row = (cur: ListResponse | StarredResponse): TaskItem => ({
    id: `tmp-${tmpSeq}`,
    list_id: listId,
    title,
    completed: false,
    position: extra.parent_id
      ? Math.max(0, ...cur.items.filter((i) => i.parent_id === extra.parent_id).map((i: TaskItem) => i.position)) + 1
      : Math.min(1, ...cur.items.filter((i) => i.list_id === listId).map((i: TaskItem) => i.position)) - 1,
    ...(extra.parent_id ? { parent_id: extra.parent_id } : {}),
    ...(extra.notes ? { notes: extra.notes } : {}),
    ...(extra.due ? { due: extra.due } : {}),
    ...(extra.starred ? { starred: true } : {}),
  });
  tmpSeq++;
  return mutate<unknown, ListResponse | StarredResponse | ListsResponse>({
    onFail: () => keepUnsaved(listId, title, false, extra.parent_id),
    optimistic: {
      [base]: (cur) => (cur && { ...cur, items: [row(cur as ListResponse), ...(cur as ListResponse).items] }) as ListResponse,
      ...(extra.starred
        ? {
            [STARRED]: (cur) => (cur && { ...cur, items: [...(cur as StarredResponse).items, row(cur as StarredResponse)] }) as StarredResponse,
            [LISTS]: (cur) => (cur && { ...cur, starred_count: (cur as ListsResponse).starred_count + 1 }) as ListsResponse,
          }
        : {}),
    },
    request: () => api.post(`${base}/items`, body),
    invalidate: [base, LISTS, ...(extra.starred ? [STARRED] : [])],
  })
    .catch(() => toast(FAILED, { kind: 'error' }))
    .then(() => undefined);
}
