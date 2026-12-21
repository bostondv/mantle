// Lists and groceries (design/mocks/lists-full.html). The app's own lists (D1), each one flat. The list's kind decides what it
// can do: a shopping list is the simple one (tick, edit in place, drag to reorder), a to-do list adds stars, descriptions, due
// dates, a sort and the task sheet. Starred (/lists/starred) gathers the starred tasks of every to-do list.
// Phone: the lists are chips under the top bar (ListChips.tsx), items are added from the tab bar's + or the list's own add row. Wide: the lists in a sidebar (Picker.tsx) and every list
// is one column. From 1000 px a shopping list gets a right column (Buy again, In the cart) and a to-do list docks the open task
// as a pane (pane.ts, sheets/TaskDetail.tsx); between 701 and 999 px the same Buy again and In the cart sit under the list and a
// task opens as the sheet.
// Lists are reordered by dragging (press and hold on touch) or Alt+Up/Down, in the sidebar and the Lists sheet.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AisleId, HouseholdResponse, ListResponse, ListsResponse, ListSort, MySyncsResponse, TaskItem, TaskListInfo } from '@fd/shared';
import { Button, EmptyState, Icon, IconButton, SectionLabel, Skeleton, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { today } from '../../clock.ts';
import { mutate, useQuery } from '../../data.ts';
import { drag, gapAt, gapKey, gapTarget, pillGhost, startPress } from '../../lib/press-drag.ts';
import { current, navigate } from '../../router.ts';
import { MenuChip, MenuSheet, type MenuOption } from '../../shell/ControlRow.tsx';
import { usePageHeader, type PhoneAction } from '../../shell/header.ts';
import { openSheet } from '../../sheets.ts';
import { ListSheet } from './sheets/ListSheet.tsx';
import { TaskDetail } from './sheets/TaskDetail.tsx';
import { ListsSheet } from './ListsSheet.tsx';
import { BuyAgain } from './BuyAgain.tsx';
import { ListChips } from './ListChips.tsx';
import { ItemRow, isPending } from './ItemRow.tsx';
import { RowsSkeleton } from './RowsSkeleton.tsx';
import { Rail, colour } from './Picker.tsx';
import { closePane, followTask, paneOn, paneTask } from './pane.ts';
import { StarredPanel } from './Starred.tsx';
import { addItem, LISTS, listPath } from './addItem.ts';
import { addMany, realIdOf } from './addAfter.ts';
import { DraftRow } from './DraftRow.tsx';
import { closeDraft, draft as openRow, openDraft, type Draft } from './draft.ts';
import { pastedLines } from './lines.ts';
import { AISLES, afterFor, aisleOf, effectiveOrder, groupByAisle, loadCollapsed, moveAisle, rowAisles, sameOrder, saveCollapsed, type AisleGroup } from './aisles.ts';
import { change, itemPath } from './itemOps.ts';
import { placedUnder } from './itemOrder.ts';
import { moved } from './reorder.ts';
import { byOrder } from './todo.ts';
import { dropAt, isFlat, isKid, isParent, loadFolded, orderTree, saveFolded, splitFamilies, type Drop, type DropRow } from './tree.ts';
import { dropUnsaved, unsaved, type Unsaved } from './unsaved.ts';
import styles from './Lists.module.css';

const MY_SYNCS = '/api/me/syncs';
const plural = (n: number) => (n === 1 ? '1 item' : `${n} items`);
const TODO_SORTS = [
  { value: 'manual' as const, label: 'My order' },
  { value: 'due' as const, label: 'Due date' },
];
const SHOP_SORTS = [
  { value: 'manual' as const, label: 'My order' },
  { value: 'aisle' as const, label: 'By aisle' },
];
const sortsFor = (kind: TaskListInfo['kind']): MenuOption<ListSort>[] => (kind === 'todo' ? TODO_SORTS : SHOP_SORTS);
/** the drag id of an aisle heading (items drag by their own id) */
const AISLE_DRAG = 'aisle:';
/** a drop key's "above" for the very top of a section */
const TOP = '$top';

function Loading() {
  return (
    <div class={styles.loading} aria-busy="true">
      <Skeleton width="40%" height={28} />
      <Skeleton height={48} radius={16} />
      <Skeleton height={20} />
      <Skeleton height={20} />
      <Skeleton height={20} />
    </div>
  );
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const change = () => setOn(mq.matches);
    mq.addEventListener('change', change);
    return () => mq.removeEventListener('change', change);
  }, []);
  return on;
}
/** Phone (700 px and below): one column, the lists are chips. Wide: the lists as a column in the sidebar. */
const usePhone = () => useMedia('(max-width: 700px)');
/** From 1000 px (the wall frame, landscape tablets, laptops): a right column beside the list (Buy again, or the task pane). */
const useDocked = () => useMedia('(min-width: 1000px)');

function ListPanel({
  info,
  onEdit,
  onSort,
  onAisleOrder,
  phone,
  docked,
}: {
  info: TaskListInfo;
  onEdit: () => void;
  onSort: (sort: ListSort) => void;
  /** a dragged or keyboard-moved aisle heading: the whole new order */
  onAisleOrder: (order: AisleId[]) => void;
  phone: boolean;
  /** 1000 px and up: a shopping list's Buy again and In the cart are a right column of their own. */
  docked: boolean;
}) {
  const base = listPath(info.id);
  const detail = useQuery<ListResponse>(base);
  // Reading the route here also re-renders on every navigation, so an Add menu hit (?add=1) focuses the input (shopping).
  const route = current.value;
  const todo = info.kind === 'todo';
  const byDueDate = todo && info.sort === 'due';
  const [draft, setDraft] = useState('');
  const addInput = useRef<HTMLInputElement>(null);
  const listEl = useRef<HTMLDivElement>(null); // wraps the panel and the right column: the open and the ticked rows are inside it
  const focusAfter = useRef<{ sel: string; until: number } | null>(null);
  const dragging = drag.value; // the drag in progress (lib/press-drag.ts), if it is one of these items
  const now = today();
  // shopping list sorted By aisle: the open items sit under aisle headings (aisles.ts)
  const aisleView = !todo && info.sort === 'aisle';
  const [collapsed, setCollapsed] = useState(() => loadCollapsed(info.id));
  const toggleAisle = (a: AisleId) => {
    const next = new Set(collapsed);
    if (!next.delete(a)) next.add(a);
    setCollapsed(next);
    saveCollapsed(info.id, next);
  };
  // the ticked rows ("Done", or "In the cart" on a shopping list) fold away behind their heading; a visit starts with them folded
  const [doneOpen, setDoneOpen] = useState(false);
  const aisleDrag = aisleView && !!dragging && dragging.id.startsWith(AISLE_DRAG);
  const itemDrag = aisleView && !!dragging && !aisleDrag;

  const loaded = !!detail.data.value;
  // the add field only exists once the list has loaded, so a shopping list focuses it then
  useEffect(() => {
    if (route.query.get('add') !== '1') return;
    if (todo) {
      navigate(route.path, { replace: true });
      openSheet('add-task', { listId: info.id });
    } else addInput.current?.focus();
  }, [route, loaded]);

  const items = detail.data.value?.items ?? [];
  // the tree in the list's order (tree.ts); sorted here too, so an optimistic change lands where the server will put it and
  // nothing moves when the response comes
  const ordered = orderTree(items, info.sort, info.aisle_order);
  const fam = splitFamilies(ordered);
  // Shopping, wide: a tick is "into the cart", so a ticked subtask leaves its parent for the cart, labelled with the parent's name.
  const shop = !todo && !phone;
  const titleOf = new Map(items.map((i) => [i.id, i.title]));
  const holdsOpen = (i: TaskItem) => i.completed && isParent(i) && (i.subtask_done ?? 0) < (i.subtask_total ?? 0);
  const open = shop ? fam.open.filter((i) => !(isKid(i) && i.completed)) : fam.open;
  const done = shop
    ? ordered
        .filter((i) => i.completed && !holdsOpen(i))
        .map((i): TaskItem => {
          if (isKid(i)) return { ...i, parent_title: titleOf.get(i.parent_id!) ?? 'Subtask' };
          const { subtask_total: _t, subtask_done: _d, ...plain } = i;
          return plain;
        })
    : fam.done;
  const openCount = items.filter((i) => !i.completed).length;
  const byId = new Map([...open, ...done].map((i) => [i.id, i]));
  // the aisle each open row sits under (a subtask follows its parent)
  const famAisle = rowAisles(open);
  // parents folded away on this device, and the subtasks that are not on screen (folded, or riding in a lifted parent)
  const [folded, setFolded] = useState(() => loadFolded(info.id));
  const toggleFold = (id: string) => {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    setFolded(next);
    saveFolded(info.id, next);
  };
  const hidden = (i: TaskItem) => isKid(i) && (folded.has(i.parent_id!) || i.parent_id === dragging?.id);
  const shown = (rows: TaskItem[]) => rows.filter((i) => !hidden(i));

  const clear = () =>
    void change(
      info.id,
      // a ticked parent with an unticked subtask stays (the Worker keeps it too)
      (list) => {
        const holding = new Set(list.filter((i) => i.parent_id && !i.completed).map((i) => i.parent_id!));
        return list.filter((i) => !i.completed || holding.has(i.id));
      },
      () => api.post(`${base}/clear`),
      'Couldn’t clear the checked items. Check the connection and try again.',
    );

  /**
   * One drop: `item` goes under `parent` (undefined = where it is, null = top level) right after the sibling `after` of its
   * section (null = first, undefined = the end of the level), and, with `aisle` or a new `title`, is filed or renamed there first
   * (PATCH). Shown at
   * once, saved as one move, rolled back with a toast if it fails. Ticked items stay after the open ones.
   */
  const settle = (item: TaskItem, o: { after?: string | null; parent?: string | null; aisle?: AisleId; title?: string }) => {
    const moves = o.after !== undefined || o.parent !== undefined;
    const renamed = o.title !== undefined && o.title !== '' && o.title !== item.title;
    if (!moves && !o.aisle && !renamed) return;
    const body = { ...(o.after !== undefined ? { after: o.after } : {}), ...(o.parent !== undefined ? { parent_id: o.parent } : {}) };
    const fields = { ...(renamed ? { title: o.title! } : {}), ...(o.aisle ? { aisle: o.aisle } : {}) };
    const patching = Object.keys(fields).length > 0;
    void change(
      info.id,
      (list) => {
        const filed = patching ? list.map((i) => (i.id === item.id ? { ...i, ...fields } : i)) : list;
        return moves ? placedUnder(filed, item.id, o.after, o.parent) : filed;
      },
      async () => {
        if (patching) await api.patch(itemPath(info.id, item.id), fields);
        if (moves) await api.post(`${itemPath(info.id, item.id)}/move`, body);
      },
      o.aisle ? 'Couldn’t move that item to another aisle. Check the connection and try again.' : 'Couldn’t save the new order. Check the connection and try again.',
      { starred: (list) => list },
    );
  };

  // ---- what a drag or a key sees: the section's rendered rows
  const dropRow = (i: TaskItem): DropRow => ({
    id: i.id,
    kind: isFlat(i) ? 'flat' : isKid(i) ? 'kid' : 'top',
    parent: i.parent_id ?? null,
    completed: i.completed,
    parentOf: isParent(i),
    hiddenKids: isParent(i) && folded.has(i.id),
  });
  /** the rendered rows (with their elements) of an item's section: one aisle By aisle, else the open or the ticked rows of the list */
  const sectionRows = (item: TaskItem) => {
    const aisle = aisleView && !item.completed ? famAisle.get(item.id) : undefined;
    const root = aisle ? listEl.current?.querySelector<HTMLElement>(`[data-aisle-group="${aisle}"]`) : listEl.current;
    return rowPairs([...(root?.querySelectorAll<HTMLElement>(`[data-sec="${item.completed ? 'done' : 'open'}"]`) ?? [])]);
  };
  const rowPairs = (els: HTMLElement[]) =>
    els.flatMap((el) => {
      const i = byId.get(el.dataset.item ?? '');
      return i ? [{ el, i }] : [];
    });
  /** a subtask may be dropped under another task (not a parent, not a flat row) */
  const canNest = (i: TaskItem) => !isParent(i) && !isFlat(i);
  /** every open top-level item but `item`, in My order (positions are shared by the aisles) */
  const openTops = (item: TaskItem) => open.filter((i) => !i.parent_id && i.id !== item.id && !isPending(i)).sort(byOrder);
  /** a drop's key: "aisle|the row the line sits under|depth" (aisle is '' outside By aisle) */
  const dropKey = (aisle: string, d: Drop) => `${aisle}|${d.above ?? TOP}|${d.depth}`;
  /** The ghost that rides the pointer: a copy of the whole row (same width and height), with a small hint ("Subtask of Dad"; a parent shows "+ 3 subtasks" for good). */
  const lift = (item: TaskItem, row: HTMLElement) => {
    const r = row.getBoundingClientRect();
    const el = document.createElement('div');
    el.className = styles.ghostRow!;
    el.setAttribute('aria-hidden', 'true');
    el.style.width = `${r.width}px`;
    el.style.setProperty('--row-h', getComputedStyle(row).getPropertyValue('--row-h'));
    const copy = row.cloneNode(true) as HTMLElement;
    for (const a of ['data-item', 'data-aisle', 'data-sec']) copy.removeAttribute(a);
    copy.classList.add(styles.ghostCopy!);
    el.appendChild(copy);
    // the space it takes where it lands: the row's own height
    listEl.current?.style.setProperty('--drag-h', `${r.height}px`);
    const hint = document.createElement('small');
    const n = item.subtask_total ?? 0;
    hint.textContent = n ? `+ ${n} subtask${n === 1 ? '' : 's'}` : '';
    hint.hidden = !n;
    el.appendChild(hint);
    return {
      el,
      hint: (text: string | null) => {
        if (n || (hint.hidden === !text && (!text || hint.textContent === text))) return;
        hint.textContent = text ?? '';
        hint.hidden = !text;
      },
    };
  };
  /** Rows are measured where they sat before the lift (the dragged row back, no gap open), so opening the gap under the pointer can't move the target. */
  const natural = <T,>(fn: () => T): T => {
    const root = listEl.current;
    root?.setAttribute('data-measure', '');
    try {
      return fn();
    } finally {
      root?.removeAttribute('data-measure');
    }
  };
  const tipFor = (item: TaskItem, d: Drop | null): string | null =>
    !d ? null : d.depth === 1 ? `Subtask of ${(d.parentRow && byId.get(d.parentRow.id)?.title) ?? ''}` : isKid(item) ? 'Top level' : null;

  /**
   * By aisle: the drop under a point. The group nearest the point wins; above its first row (on the heading) is gap 0. Inside the
   * dragged item's own aisle the sideways slide picks the depth; across aisles it is vertical only.
   */
  const aisleDrop = (item: TaskItem, x: number, y: number, dx: number): { aisle: AisleId; drop: Drop } | null => {
    let best: HTMLElement | null = null;
    let bestD = Infinity;
    for (const g of listEl.current?.querySelectorAll<HTMLElement>('[data-aisle-group]') ?? []) {
      const b = g.getBoundingClientRect();
      const d = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
      if (d < bestD) {
        bestD = d;
        best = g;
      }
    }
    if (!best) return null;
    const a = best.dataset.aisleGroup as AisleId;
    const rows = rowPairs([...best.querySelectorAll<HTMLElement>('[data-sec="open"]')]);
    const gap = !rows.length || y < rows[0]!.el.getBoundingClientRect().top ? 0 : gapAt(rows.map((r) => r.el), x, y);
    if (gap === null) return null;
    const same = a === famAisle.get(item.id);
    if (same && isFlat(item)) return null; // a flattened subtask is ordered by its own name: it can only be filed in another aisle
    const drop = dropAt(rows.map((r) => dropRow(r.i)), dropRow(item), gap, same ? dx : 0, same && canNest(item));
    return drop ? { aisle: a, drop } : null;
  };

  const pressInAisle = (e: PointerEvent, item: TaskItem) => {
    const cur = famAisle.get(item.id) ?? aisleOf(item);
    const ghost = lift(item, e.currentTarget as HTMLElement);
    const plans = new Map<string, { aisle: AisleId; drop: Drop }>();
    let x0: number | null = null;
    startPress(e, item.id, {
      anchor: true,
      resolve: (x, y) => natural(() => {
        x0 ??= x;
        const plan = aisleDrop(item, x, y, x - x0);
        ghost.hint(plan && plan.aisle === cur ? tipFor(item, plan.drop) : null);
        if (!plan) return null;
        const key = dropKey(plan.aisle, plan.drop);
        plans.set(key, plan);
        return key;
      }),
      ghost: () => ghost.el,
      onDrop: (key) => {
        const plan = plans.get(key);
        if (!plan) return;
        const { aisle: target, drop: d } = plan;
        // a flattened subtask is only filed; a subtask put at top level takes the aisle it sat under
        const file = target !== cur || (isKid(item) && d.depth === 0 && aisleOf(item) !== target);
        if (isFlat(item)) return settle(item, { aisle: target });
        let after = d.after;
        if (d.depth === 0) {
          // top-level places are shared by every aisle: the drop's anchor, as a place in My order
          const tops = open.filter((i) => famAisle.get(i.id) === target && !i.parent_id && i.id !== item.id && !isPending(i));
          after = afterFor(openTops(item), tops, d.after ? tops.findIndex((i) => i.id === d.after) + 1 : 0);
        }
        settle(item, { after, parent: d.depth === 1 ? d.parent : isKid(item) ? null : undefined, aisle: file ? target : undefined });
      },
    });
  };

  /** The aisles shown now, in order, without Other (which stays last and does not move). */
  const movableAisles = (): AisleId[] => groupByAisle(open, info.aisle_order).map((g) => g.aisle).filter((a) => a !== 'other');
  const putAisle = (a: AisleId, shown: AisleId[], to: number) => {
    const without = shown.filter((x) => x !== a);
    const next = moveAisle(effectiveOrder(info.aisle_order), a, without[to] ?? null);
    if (!sameOrder(next, effectiveOrder(info.aisle_order))) onAisleOrder(next);
  };
  /** Press and hold (touch) or drag (mouse) on an aisle heading: every aisle folds to its heading and the line shows the slot. */
  const pressAisle = (e: PointerEvent, a: AisleId) => {
    const shown = movableAisles();
    const from = shown.indexOf(a);
    startPress(e, AISLE_DRAG + a, {
      resolve: (x, y) => {
        const heads = [...(listEl.current?.querySelectorAll<HTMLElement>('[data-aisle-head]') ?? [])].filter((h) => h.dataset.aisleHead !== 'other');
        return gapKey(gapAt(heads, x, y), from);
      },
      ghost: () => pillGhost(AISLES[a].label, AISLES[a].emoji),
      onDrop: (key) => putAisle(a, shown, gapTarget(Number(key), from)),
    });
  };
  /** Alt+Up / Alt+Down on an aisle heading moves it one aisle. */
  const keyAisle = (e: KeyboardEvent, a: AisleId) => {
    const step = e.altKey && e.key === 'ArrowUp' ? -1 : e.altKey && e.key === 'ArrowDown' ? 1 : 0;
    if (!step || a === 'other') return;
    e.preventDefault();
    const shown = movableAisles();
    const to = shown.indexOf(a) + step;
    if (to < 0 || to >= shown.length) return;
    focusAfter.current = { sel: `[data-aisle-head="${a}"]`, until: Date.now() + 1500 };
    putAisle(a, shown, to);
  };
  /** Press-and-hold (touch) or drag (mouse) on a row; the line shows where it will land, and a slide sideways sets its depth. */
  const press = (e: PointerEvent, item: TaskItem) => {
    if (aisleView && !item.completed) return pressInAisle(e, item);
    const ghost = lift(item, e.currentTarget as HTMLElement);
    const plans = new Map<string, Drop>();
    let x0: number | null = null;
    startPress(e, item.id, {
      anchor: true,
      resolve: (x, y) => natural(() => {
        x0 ??= x; // the slide is read from where the row was lifted
        const rows = sectionRows(item);
        const gap = gapAt(rows.map((r) => r.el), x, y);
        if (gap === null) return null;
        const drop = dropAt(rows.map((r) => dropRow(r.i)), dropRow(item), gap, x - x0, canNest(item));
        ghost.hint(tipFor(item, drop));
        if (!drop) return null;
        const key = dropKey('', drop);
        plans.set(key, drop);
        return key;
      }),
      ghost: () => ghost.el,
      onDrop: (key) => {
        const d = plans.get(key);
        if (d) settle(item, { after: d.after, parent: d.parent });
      },
    });
  };

  /** Focus goes back to this row's title after a move (see the effect below). */
  const keep = (item: TaskItem) => {
    focusAfter.current = { sel: `[data-item="${CSS.escape(item.id)}"] [data-title]`, until: Date.now() + 1500 };
  };
  /**
   * Tab makes a row a subtask of the task above, Shift+Tab makes a subtask top level. `title`, when given, is the title as typed
   * while editing: it is saved in the same move. Returns whether the row moved.
   */
  const indent = (item: TaskItem, outdent: boolean, title?: string): boolean => {
    if (isFlat(item)) return false;
    if (outdent) {
      if (!isKid(item)) return false;
      keep(item);
      const was = famAisle.get(item.id);
      settle(item, { parent: null, title, aisle: aisleView && was && aisleOf(item) !== was ? was : undefined });
      return true;
    }
    if (isKid(item) || isParent(item)) return false;
    const rows = sectionRows(item).map((r) => r.i);
    const above = rows.slice(0, rows.findIndex((i) => i.id === item.id)).reverse().find((i) => !i.parent_id);
    if (!above) return false;
    keep(item);
    settle(item, { parent: above.id, title });
    return true;
  };

  /**
   * On a focused row: Alt+Up / Alt+Down moves it one step among its siblings (a parent takes its subtasks along), Tab makes it a
   * subtask of the task above, Shift+Tab makes a subtask top level. The non-drag way to reorder and indent.
   */
  const keyRow = (e: KeyboardEvent, item: TaskItem) => {
    if (isFlat(item)) return;
    if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey && (e.target as HTMLElement).hasAttribute('data-title')) {
      if (indent(item, e.shiftKey)) e.preventDefault();
      return;
    }
    const step = e.altKey && e.key === 'ArrowUp' ? -1 : e.altKey && e.key === 'ArrowDown' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const level = sectionRows(item)
      .map((r) => r.i)
      .filter((i) => i.completed === item.completed && (isKid(item) ? i.parent_id === item.parent_id : !i.parent_id));
    const from = level.findIndex((i) => i.id === item.id);
    const to = from + step;
    if (from < 0 || to < 0 || to >= level.length) return;
    const without = level.filter((i) => i.id !== item.id);
    keep(item);
    const after = aisleView && !item.completed && !isKid(item) ? afterFor(openTops(item), without, to) : to === 0 ? null : without[to - 1]!.id;
    if (after !== undefined) settle(item, { after });
  };

  // a keyboard move re-renders the rows: put focus back on the moved row's title
  useEffect(() => {
    // the move re-renders more than once (optimistic, then the refetch) and a moved row can lose focus each time, so for a
    // moment every render puts focus back if it fell to the page
    const f = focusAfter.current;
    if (!f) return;
    if (Date.now() > f.until) {
      focusAfter.current = null;
      return;
    }
    const target = listEl.current?.querySelector<HTMLElement>(f.sel);
    if (target && (document.activeElement === document.body || !document.activeElement)) target.focus();
  });

  const pending = unsaved.value.filter((u) => u.list === info.id);
  const retry = (u: Unsaved) => {
    dropUnsaved(u.id);
    addItem(info.id, u.title, u.parent ? { parent_id: u.parent } : {});
  };
  const unsavedRow = (u: Unsaved) => (
    <li key={u.id} class={`${styles.item} ${styles.unsaved}`}>
      <Icon name="wifi-off" />
      <button type="button" class={styles.unsavedTitle} disabled={u.saving} onClick={() => retry(u)}>
        {u.title}
        <small>{u.saving ? 'Saving…' : 'Not saved — tap to retry'}</small>
      </button>
      <IconButton icon="x" size="sm" variant="ghost" aria-label={`Discard ${u.title}`} onClick={() => dropUnsaved(u.id)} />
    </li>
  );

  const dragItem = dragging && !dragging.id.startsWith(AISLE_DRAG) ? byId.get(dragging.id) : undefined;
  /** the drop under the pointer: the line sits under row `above` (or at the top of the section) at `depth` */
  const dropping = dragItem && dragging!.over !== null ? dragging!.over.split('|') : null;
  /** `first`: the first row shown of its section, where a drop at the very top draws its line */
  const row = (item: TaskItem, sec: 'open' | 'done', first: boolean) => {
    const own = !isPending(item);
    const draggable = own && !byDueDate && !(shop && sec === 'done' && isFlat(item));
    const ar = aisleView && sec === 'open' ? famAisle.get(item.id) : undefined;
    let line = '';
    if (dropping && dragItem && dragItem.completed === (sec === 'done') && dropping[0] === (ar ?? '')) {
      const inset = dropping[2] === '1' ? ` ${styles.rowIn}` : '';
      if (dropping[1] === item.id) line = ` ${styles.rowAfter}${inset}`;
      else if (dropping[1] === TOP && first) line = ` ${styles.rowBefore}${inset}`;
    }
    // while it is lifted, the dragged row folds away; with no place chosen (or its own) it keeps its space as the gap
    const noGap = dragging?.id === item.id && (dragging.over === null || !dropping);
    return (
      <ItemRow
        key={item.id}
        item={item}
        kind={info.kind}
        today={now}
        tree
        folded={folded.has(item.id)}
        onFold={() => toggleFold(item.id)}
        onNext={own ? startDraft : undefined}
        onBelow={own ? pasteBelow : undefined}
        onIndent={draggable ? (outdent, title) => indent(item, outdent, title) : undefined}
        grip={draggable}
        data-item={own ? item.id : undefined}
        data-aisle={ar}
        data-sec={own ? sec : undefined}
        class={`${draggable ? styles.drags : ''}${dragging?.id === item.id ? ` ${styles.rowLifted}${noGap ? ` ${styles.rowHole}` : ''}` : ''}${isParent(item) && !isKid(item) && !folded.has(item.id) && !shop ? ` ${styles.parentOpen}` : ''}${line}`}
        onPointerDown={draggable ? (e) => ((e.target as Element).closest('[data-grip]') ? press(e, item) : undefined) : undefined}
        onKeyDown={draggable ? (e) => keyRow(e, item) : undefined}
      />
    );
  };
  /** The blank row under an item after Enter (draft.ts) sits in its section; under a parent it comes after the last subtask shown. */
  const dr = openRow.value?.list === info.id ? openRow.value : null;
  const draftAt = (vis: TaskItem[], d: Draft) => {
    const i = vis.findIndex((r) => r.id === d.after || r.id === realIdOf(d.after));
    if (i < 0 || d.parent) return i;
    let j = i;
    while (vis[j + 1] && isKid(vis[j + 1]!) && vis[j + 1]!.parent_id === vis[i]!.id) j++;
    return j;
  };
  const rows = (list: TaskItem[], sec: 'open' | 'done') => {
    const vis = shown(list);
    const at = sec === 'open' && dr ? draftAt(vis, dr) : -1;
    return vis.flatMap((r, n) => {
      const el = row(r, sec, n === 0);
      return n === at ? [el, <DraftRow key={`draft-${dr!.n}`} d={dr!} todo={todo} />] : [el];
    });
  };
  // a draft belongs to the list it was opened in
  useEffect(
    () => () => {
      if (openRow.peek()?.list === info.id) closeDraft();
    },
    [info.id],
  );
  /** Enter in an item's title: a blank row under it (not for a ticked item: new items are open). */
  const startDraft = (item: TaskItem) => {
    if (item.completed || isPending(item)) return false;
    openDraft(info.id, item.id, isKid(item) ? item.parent_id! : undefined);
    return true;
  };
  /** Several lines pasted into an item's title: the rest go in right after it (a subtask's go in under the same parent). */
  const pasteBelow = (item: TaskItem, rest: string[]) =>
    addMany(info.id, rest, { ...(item.completed ? {} : { after: item.id }), ...(isKid(item) ? { parent_id: item.parent_id! } : {}) });

  /** One aisle: its heading (tap collapses, press and hold lifts it) and its open rows. */
  const groupEl = (g: AisleGroup) => {
    const a = g.aisle;
    const meta = AISLES[a];
    const shut = collapsed.has(a);
    const movable = a !== 'other';
    const heads = aisleDrag ? movableAisles() : [];
    const hi = heads.indexOf(a);
    const hover = aisleDrag ? dragging!.over : null;
    const slot = hover === null || hi < 0 ? '' : hover === String(hi) ? ` ${styles.slotBefore}` : hi === heads.length - 1 && hover === String(heads.length) ? ` ${styles.slotAfter}` : '';
    const target = itemDrag && dropping?.[0] === a && !g.items.some((i) => i.id === dragging!.id);
    return (
      <div key={a} class={`${styles.aisle}${dragging?.id === AISLE_DRAG + a ? ` ${styles.lifted}` : ''}${slot}`} data-aisle-group={a}>
        <h3 class={styles.aisleH}>
          <button
            type="button"
            class={`${styles.aisleHead}${movable ? ` ${styles.drags}` : ''}${target ? ` ${styles.aisleTarget}` : ''}${g.items.length === 0 ? ` ${styles.aisleEmpty}` : ''}`}
            data-aisle-head={a}
            aria-expanded={!shut}
            aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
            onClick={() => toggleAisle(a)}
            onPointerDown={movable ? (e) => pressAisle(e, a) : undefined}
            onKeyDown={movable ? (e) => keyAisle(e, a) : undefined}
          >
            <span class={styles.aisleEmoji} aria-hidden="true">{meta.emoji}</span>
            <span class={styles.aisleName}>{meta.label}</span>
            <span class={styles.aisleN}>{g.items.length}</span>
            <Icon name={shut ? 'chevron-right' : 'chevron-down'} />
          </button>
        </h3>
        {shut || aisleDrag || g.items.length === 0 ? null : (
          <ul class={styles.items} style={colour(info.color)}>
            {rows(g.items, 'open')}
          </ul>
        )}
      </div>
    );
  };

  const newTask = () => openSheet('add-task', { listId: info.id });
  // wide to-do lists add from the header button instead (next to Sort)
  const addRow = todo ? (
    phone ? (
    <li class={styles.addLi}>
      <button type="button" class={styles.addRow} onClick={newTask}>
        <span class={styles.ring}>
          <Icon name="plus" />
        </span>
        Add a task
      </button>
    </li>
    ) : null
  ) : (
    <li class={styles.addLi}>
      <form
        class={styles.addRow}
        onSubmit={(e) => {
          e.preventDefault();
          const title = draft.trim();
          if (!title) return;
          setDraft('');
          addItem(info.id, title);
        }}
      >
        <span class={styles.ring}>
          <Icon name="plus" />
        </span>
        <input
          ref={addInput}
          class={styles.addInput}
          value={draft}
          placeholder="Add an item"
          aria-label={`Add an item to ${info.title}`}
          autoComplete="off"
          enterKeyHint="done"
          onInput={(e) => setDraft(e.currentTarget.value)}
          onPaste={(e) => {
            // several lines: one item each, in the order pasted, at the top
            const lines = pastedLines(e);
            if (!lines) return;
            e.preventDefault();
            setDraft('');
            addMany(info.id, lines);
          }}
        />
        {draft.trim() ? <IconButton type="submit" icon="arrow-up" size="sm" variant="dark" aria-label="Add" /> : null}
      </form>
    </li>
  );

  // Shopping, wide: ticked items are "In the cart" (not "Done") and Buy again sits with them, in a right column from 1000 px
  // and under the list before that. A to-do list keeps its Done section under the list.
  const sideCol = shop && docked;
  const cart = (
    <div class={sideCol ? styles.cart : undefined}>
      <div class={`${styles.donehead}${sideCol ? ` ${styles.cartHead}` : ''}`}>
        {done.length > 0 ? (
          <button type="button" class={styles.doneToggle} aria-expanded={doneOpen} onClick={() => setDoneOpen(!doneOpen)}>
            <span class="fd-label">
              {shop ? 'In the cart' : 'Done'} · {done.length}
            </span>
            <Icon name={doneOpen ? 'chevron-down' : 'chevron-right'} />
          </button>
        ) : (
          <SectionLabel>
            {shop ? 'In the cart' : 'Done'} · {done.length}
          </SectionLabel>
        )}
        {done.length > 0 ? (
          <button type="button" class="fd-chip fd-chip-sm fd-chip-btn" aria-label={`Clear ${done.length} checked`} onClick={clear}>
            <Icon name="check" />
            Clear
          </button>
        ) : null}
      </div>
      {done.length > 0 ? (
        doneOpen ? (
          <ul class={styles.items} style={colour(info.color)}>
            {rows(done, 'done')}
          </ul>
        ) : null
      ) : (
        <p class={styles.hint}>Ticked items wait here until you clear them.</p>
      )}
    </div>
  );
  const buyAgain = shop && loaded ? <BuyAgain listId={info.id} listTitle={info.title} openTitles={items.map((i) => i.title).join("\n")} /> : null;

  return (
    <div ref={listEl} class={styles.fill}>
      <section class={styles.panel}>
        {phone ? null : (
          <div class={styles.ph}>
            <h2>
              {info.emoji ? <span class={styles.titleEmoji} aria-hidden="true">{info.emoji}</span> : null}
              {info.title}
              {loaded ? <small>{plural(openCount)}</small> : null}
            </h2>
            <MenuChip label="Sort by" value={info.sort} options={sortsFor(info.kind)} onPick={onSort} />
            {todo ? (
              <Button size="sm" icon="plus" onClick={newTask}>
                Add a task
              </Button>
            ) : null}
            <IconButton icon="pencil" size="sm" variant="ghost" aria-label={`Edit ${info.title}`} onClick={onEdit} />
          </div>
        )}
        {loaded || pending.length > 0 ? (
          <>
            <ul class={styles.items} style={colour(info.color)}>
              {addRow}
              {aisleView ? null : rows(open, 'open')}
              {pending.map(unsavedRow)}
            </ul>
            {aisleView ? groupByAisle(open, info.aisle_order, itemDrag).map(groupEl) : null}
            {sideCol ? null : (
              <>
                {buyAgain}
                {done.length > 0 ? cart : null}
              </>
            )}
          </>
        ) : detail.error.value ? (
          <EmptyState icon="wifi" title="Couldn’t load this list">
            Check your connection and try again.
          </EmptyState>
        ) : (
          <RowsSkeleton />
        )}
      </section>
      {sideCol ? (
        <aside class={styles.aside} aria-label="Buy again and in the cart">
          {buyAgain}
          {loaded ? cart : <RowsSkeleton />}
        </aside>
      ) : null}
    </div>
  );
}

export default function Lists() {
  const route = current.value;
  const phone = usePhone();
  const docked = useDocked() && !phone;
  const lists = useQuery<ListsResponse>(LISTS);
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  // the adult's own Google Tasks bindings, for the "Synced to your Tasks" mark (a frame has none: the query just fails)
  const mine = useQuery<MySyncsResponse>(MY_SYNCS, { poll: false });
  const all = lists.data.value?.lists;
  const starredCount = lists.data.value?.starred_count ?? 0;
  /** Drag or arrow-key move of a list: shown at once, saved as the whole order, rolled back if the save fails. */
  const reorder = (from: number, to: number) => {
    const cur = lists.data.value?.lists;
    if (!cur) return;
    const ids = moved(cur, from, to).map((l) => l.id);
    void mutate<unknown, ListsResponse>({
      optimistic: { [LISTS]: (cur) => (cur && { ...cur, lists: moved(cur.lists, from, to) }) as ListsResponse },
      request: () => api.put('/api/lists/order', { ids }),
      invalidate: [LISTS],
    }).catch(() => toast('Couldn’t save the new order. Check the connection and try again.', { kind: 'error' }));
  };
  /** A list's sort: shown at once, stored on the list. */
  const setSort = (list: TaskListInfo, sort: ListSort) =>
    void mutate<unknown, ListsResponse>({
      optimistic: { [LISTS]: (cur) => (cur && { ...cur, lists: cur.lists.map((l) => (l.id === list.id ? { ...l, sort } : l)) }) as ListsResponse },
      request: () => api.patch(listPath(list.id), { sort }),
      invalidate: [LISTS],
    }).catch(() => toast('Couldn’t change the sort. Check the connection and try again.', { kind: 'error' }));
  /** The order of a list's aisles (a full permutation): shown at once, rolled back if the save fails. */
  const setAisleOrder = (list: TaskListInfo, aisle_order: AisleId[]) =>
    void mutate<unknown, ListsResponse>({
      optimistic: { [LISTS]: (cur) => (cur && { ...cur, lists: cur.lists.map((l) => (l.id === list.id ? { ...l, aisle_order } : l)) }) as ListsResponse },
      request: () => api.patch(listPath(list.id), { aisle_order }),
      invalidate: [LISTS],
    }).catch(() => toast('Couldn’t save the aisle order. Check the connection and try again.', { kind: 'error' }));
  // the New list sheet (no list) or the Edit list sheet of one list
  const [sheet, setSheet] = useState<{ list?: TaskListInfo } | null>(null);
  // the Lists sheet (phone): reorder, rename or archive one, make a new one
  const [picker, setPicker] = useState(false);
  const [sortMenu, setSortMenu] = useState(false);

  // /lists opens the grocery list from the household config, else the first list. Waits for the household so it doesn't flash the first list.
  const routeId = route.params.id;
  const onStarred = routeId === 'starred';
  const home = household.data.value?.groceryList;
  const homeReady = home !== undefined || household.error.value !== undefined;
  const pick = onStarred ? undefined : all && (routeId !== undefined ? all.find((l) => l.id === routeId) : homeReady ? (all.find((l) => l.id === home) ?? all[0]) : undefined);
  const selected = onStarred ? 'starred' : (pick?.id ?? routeId ?? '');

  // From 1000 px a task opens in the docked pane (pane.ts); anywhere else it opens as the sheet. Leaving the screen, narrowing
  // the window or opening another list closes the pane.
  useEffect(() => {
    paneOn.value = docked;
    if (!docked) closePane();
    return () => {
      paneOn.value = false;
      closePane();
    };
  }, [docked]);
  useEffect(() => closePane(), [selected]);
  const task = docked ? paneTask.value : null;

  const phoneActions: PhoneAction[] = [];
  if (pick) phoneActions.push({ icon: 'arrow-up-down', label: 'Sort', badge: pick.sort !== 'manual', haspopup: 'menu', onClick: () => setSortMenu(true) });
  if (pick) phoneActions.push({ icon: 'pencil', label: 'Edit list', haspopup: 'dialog', onClick: () => setSheet({ list: pick }) });
  // New list is the wide header's button; on a phone it is the Lists sheet's footer (the tab bar's + is for items).
  usePageHeader({ title: 'Lists', actions: <Button icon="plus" onClick={() => setSheet({})}>New list</Button>, phoneActions });

  const sheetOpen = sheet ? <ListSheet list={sheet.list} close={() => setSheet(null)} /> : null;
  if (!all) return lists.error.value ? <EmptyState icon="wifi" title="Couldn’t load your lists">Check your connection and try again.</EmptyState> : <Loading />;
  if (all.length === 0) {
    return (
      <>
        <EmptyState icon="list" title="No lists yet" action={<Button variant="primary" icon="plus" onClick={() => setSheet({})}>New list</Button>}>
          Make one for the groceries, the packing, or anything else the family keeps track of.
        </EmptyState>
        {sheetOpen}
      </>
    );
  }

  const synced = new Set((mine.data.value?.lists ?? []).filter((s) => s.status === 'active').map((s) => s.list_id));
  const pickerOpen = picker ? (
    <ListsSheet
      lists={all}
      selected={selected}
      synced={synced}
      onMove={reorder}
      onNew={() => {
        setPicker(false);
        setSheet({});
      }}
      close={() => setPicker(false)}
    />
  ) : null;
  const sortOpen =
    sortMenu && pick ? <MenuSheet label="Sort by" value={pick.sort} options={sortsFor(pick.kind)} onPick={(s) => setSort(pick, s)} onClose={() => setSortMenu(false)} /> : null;

  return (
    <div class={`${styles.lists}${docked && (task || pick?.kind === 'shopping') ? ` ${task ? styles.withPane : styles.withAside}` : ''}`}>
      {phone ? <ListChips lists={all} starred={starredCount} selected={selected} onAll={() => setPicker(true)} /> : <Rail lists={all} starred={starredCount} selected={selected} onMove={reorder} />}
      {onStarred ? (
        <StarredPanel key="starred" lists={all} count={starredCount} phone={phone} />
      ) : pick ? (
        <ListPanel
          key={pick.id}
          info={pick}
          onEdit={() => setSheet({ list: pick })}
          onSort={(s) => setSort(pick, s)}
          onAisleOrder={(o) => setAisleOrder(pick, o)}
          phone={phone}
          docked={docked}
        />
      ) : routeId !== undefined ? (
        <EmptyState icon="search" title="That list doesn’t exist" action={<Button variant="primary" href="/lists">All lists</Button>}>
          It may have been archived, or it was never there.
        </EmptyState>
      ) : (
        <section class={styles.panel} aria-busy="true">
          <Loading />
        </section>
      )}
      {task ? <TaskDetail key={task.seq} variant="pane" listId={task.listId} itemId={task.itemId} close={closePane} onAt={followTask} /> : null}
      {sheetOpen}
      {pickerOpen}
      {sortOpen}
    </div>
  );
}
