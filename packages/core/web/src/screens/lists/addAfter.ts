// Adds that go to a place in the list (not just the top): right after an item (typing Enter in an item's title, pasting several
// lines into it) or several at once (a pasted block). Like addItem.ts: the row shows at once, the request is retried, and one the
// server never takes stays as a "Not saved" row (unsaved.ts) with its text.
// Creates of one list go out one at a time, in the order they were made, so an item typed after one that is still being created
// waits for it: its after_id is the real id the server gave that one (never a tmp- id), and the order the person typed is the
// order on the list.
import type { AddItemRequest, BulkAddItemsRequest, BulkAddItemsResponse, ListResponse, TaskItem } from '@fd/shared';
import { toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, peek } from '../../data.ts';
import { FAILED, LISTS, listPath, type ItemExtras } from './addItem.ts';
import { itemPath, STARRED } from './itemOps.ts';
import { placedUnder } from './itemOrder.ts';
import { dropUnsaved, keepUnsaved, settleUnsaved } from './unsaved.ts';

let seq = 0;
/** the real id of an item added here, once the server has it */
const realIds = new Map<string, string>();
/** where a tmp item was meant to go, for an item waiting on one that failed */
const placedAfter = new Map<string, string | undefined>();
/** each list's queue: resolves when its latest create has settled */
const tails = new Map<string, Promise<void>>();

const isTmp = (id: string) => id.startsWith('tmp-');
/** An id as the server knows it: a tmp- id of an add made here becomes its real id once that is known. */
export const realIdOf = (id: string): string => realIds.get(id) ?? id;

/** The id to send as after_id: real already, or the real id of a create that has settled; if that one failed, what it was after. */
function wire(after: string | undefined): string | undefined {
  let a = after;
  while (a && isTmp(a)) {
    const r = realIds.get(a);
    if (r) return r;
    a = placedAfter.get(a);
  }
  return a;
}

/** A turn in the list's queue: wait for `ready`, call `release` when this create has settled (more than once is fine). */
function turn(listId: string): { ready: Promise<void>; release: () => void } {
  const ready = tails.get(listId) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  tails.set(listId, mine);
  return { ready, release };
}

export interface Where {
  /** goes right after this item (top-level: after its whole family); without it the item goes first, a subtask last */
  after?: string;
  /** a subtask of this top-level task */
  parent_id?: string;
}
export interface Added {
  /** the optimistic row's id */
  id: string;
  done: Promise<void>;
}

/** Optimistic rows for `titles` placed per `where` in `items` (a list's items, any order). */
function withRows(items: TaskItem[], listId: string, ids: string[], titles: string[], where: Where, extra: ItemExtras): TaskItem[] {
  const own = items.filter((i) => i.list_id === listId);
  const at = where.parent_id
    ? Math.max(0, ...own.filter((i) => i.parent_id === where.parent_id).map((i) => i.position)) + 1
    : Math.min(1, ...own.map((i) => i.position)) - ids.length;
  let next = [
    ...items,
    ...ids.map(
      (id, k): TaskItem => ({
        id,
        list_id: listId,
        title: titles[k]!,
        completed: false,
        position: at + k,
        ...(where.parent_id ? { parent_id: where.parent_id } : {}),
        ...(extra.notes ? { notes: extra.notes } : {}),
        ...(extra.due ? { due: extra.due } : {}),
        ...(extra.starred ? { starred: true } : {}),
      }),
    ),
  ];
  if (where.after) ids.forEach((id, k) => (next = placedUnder(next, id, k === 0 ? where.after : ids[k - 1], where.parent_id ?? null)));
  return next;
}

/** One item added at `where`. */
export function addAfter(listId: string, title: string, where: Where = {}, extra: ItemExtras = {}): Added {
  const base = listPath(listId);
  const id = `tmp-a${++seq}`;
  placedAfter.set(id, where.after);
  const { ready, release } = turn(listId);
  const cached = peek<ListResponse>(base);
  // a subtask goes last on the server; if it is meant for the middle it is moved there once it exists
  const anchor = where.parent_id && where.after ? cached?.items.find((i) => i.id === where.after) : undefined;
  const middle = !!anchor && !!cached?.items.some((i) => i.parent_id === where.parent_id && i.position > anchor.position);
  const send = async () => {
    await ready;
    const after = wire(where.after);
    const body: AddItemRequest & ItemExtras = {
      title,
      ...extra,
      ...(where.parent_id ? { parent_id: where.parent_id } : after ? { after_id: after } : {}),
    };
    const item = await api.post<TaskItem>(`${base}/items`, body);
    realIds.set(id, item.id);
    release();
    if (middle && after) await api.post(`${itemPath(listId, item.id)}/move`, { after, parent_id: where.parent_id }).catch(() => undefined); // saved already: stays last if this fails
    return item;
  };
  const invalidate = [base, LISTS, ...(extra.starred ? [STARRED] : [])];
  if (!cached) {
    // the list hasn't loaded: the text shows as a kept row until the server has it
    const kept = keepUnsaved(listId, title, true, where.parent_id);
    const done = mutate({ request: send, invalidate }).then(
      () => dropUnsaved(kept.id),
      () => {
        settleUnsaved(kept.id);
        toast(FAILED, { kind: 'error' });
      },
    );
    return { id, done: done.finally(release) };
  }
  const done = mutate<unknown, ListResponse>({
    onFail: () => {
      keepUnsaved(listId, title, false, where.parent_id);
      release();
    },
    optimistic: { [base]: (cur) => (cur && { ...cur, items: withRows(cur.items, listId, [id], [title], where, extra) }) as ListResponse },
    request: send,
    invalidate,
  })
    .catch(() => toast(FAILED, { kind: 'error' }))
    .then(() => undefined);
  return { id, done };
}

/** Several items in order, as a block at `where` (a pasted list). All or nothing on the server; a failure keeps every line. */
export function addMany(listId: string, titles: string[], where: Where = {}): Added[] {
  if (where.parent_id) {
    // subtasks have no bulk endpoint: one after another, each right after the one before
    const out: Added[] = [];
    let after = where.after;
    for (const t of titles) {
      const a = addAfter(listId, t, { parent_id: where.parent_id, ...(after ? { after } : {}) });
      out.push(a);
      after = a.id;
    }
    return out;
  }
  const out: Added[] = [];
  for (let from = 0; from < titles.length; from += 100) {
    const chunk = titles.slice(from, from + 100);
    const added = addBlock(listId, chunk, out.length ? { after: out[out.length - 1]!.id } : where);
    out.push(...added);
  }
  return out;
}

function addBlock(listId: string, titles: string[], where: Where): Added[] {
  const base = listPath(listId);
  const ids = titles.map(() => `tmp-a${++seq}`);
  const { ready, release } = turn(listId);
  ids.forEach((id, k) => placedAfter.set(id, k === 0 ? where.after : ids[k - 1]));
  const send = async () => {
    await ready;
    const after = wire(where.after);
    const body: BulkAddItemsRequest = { titles, ...(after ? { after_id: after } : {}) };
    const res = await api.post<BulkAddItemsResponse>(`${base}/items/bulk`, body);
    res.items.forEach((item, k) => ids[k] && realIds.set(ids[k]!, item.id));
    release();
    return res;
  };
  const keepAll = () => titles.map((t) => keepUnsaved(listId, t));
  let done: Promise<void>;
  if (!peek<ListResponse>(base)) {
    const kept = titles.map((t) => keepUnsaved(listId, t, true));
    done = mutate({ request: send, invalidate: [base, LISTS] }).then(
      () => kept.forEach((k) => dropUnsaved(k.id)),
      () => {
        kept.forEach((k) => settleUnsaved(k.id));
        toast(FAILED, { kind: 'error' });
      },
    );
  } else {
    done = mutate<unknown, ListResponse>({
      onFail: () => {
        keepAll();
        release();
      },
      optimistic: { [base]: (cur) => (cur && { ...cur, items: withRows(cur.items, listId, ids, titles, where, {}) }) as ListResponse },
      request: send,
      invalidate: [base, LISTS],
    })
      .catch(() => toast(FAILED, { kind: 'error' }))
      .then(() => undefined);
  }
  return ids.map((id) => ({ id, done }));
}
