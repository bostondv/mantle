// Drag to reorder for the recipe editor and review lists. Pointer Events on a handle (touch and mouse alike), the row
// moves with transform only, the list is reordered on drop. Arrow keys on the focused handle move a row one step.
import { useEffect, useRef } from 'preact/hooks';

/** A copy of `list` with the item at `from` taken out and put back at `to` (the final index). */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** Pixels from the top or bottom of the scrolling area where a drag scrolls it. */
const EDGE = 48;
/** Largest scroll step per frame while dragging near an edge. */
const MAX_SCROLL = 24;

/** Nearest ancestor that scrolls vertically, or null for the page. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

interface Drag {
  pointerId: number;
  from: number;
  row: HTMLElement;
  handle: HTMLElement;
  scroller: HTMLElement | null;
  startTop: number;
  startY: number;
  height: number;
  lastY: number;
  translate: number;
  target: number;
  frame: number | null;
}

export interface Reorder {
  /** Props for the drag handle of the row at `index`. The handle needs `data-handle` so focus can return to it. */
  handleProps: (index: number) => {
    'data-handle': true;
    onPointerDown: (e: PointerEvent) => void;
    onPointerMove: (e: PointerEvent) => void;
    onPointerUp: (e: PointerEvent) => void;
    onPointerCancel: (e: PointerEvent) => void;
    onKeyDown: (e: KeyboardEvent) => void;
  };
}

/**
 * `list` is the <ul>/<ol> whose direct children are the rows, in order. `onMove(from, to)` receives the final index:
 * the row at `from` is taken out and put back at `to`.
 */
export function useReorder(list: { current: HTMLElement | null }, count: number, onMove: (from: number, to: number) => void): Reorder {
  const drag = useRef<Drag | null>(null);
  const focusAfter = useRef<number | null>(null);
  const moveRef = useRef(onMove);
  moveRef.current = onMove;

  // A keyboard move re-renders the rows, which can drop focus from the handle; put it back on the moved row.
  useEffect(() => {
    if (focusAfter.current === null) return;
    const row = list.current?.children[focusAfter.current] as HTMLElement | undefined;
    row?.querySelector<HTMLElement>('[data-handle]')?.focus();
    focusAfter.current = null;
  });

  // Stop any frame loop if the list goes away mid-drag.
  useEffect(
    () => () => {
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
      drag.current = null;
    },
    [],
  );

  const tick = () => {
    const d = drag.current;
    if (!d) return;
    d.frame = null;
    const box = d.scroller ? d.scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    let dy = 0;
    if (d.lastY < box.top + EDGE) dy = -Math.min(MAX_SCROLL, Math.ceil((box.top + EDGE - d.lastY) / 3));
    else if (d.lastY > box.bottom - EDGE) dy = Math.min(MAX_SCROLL, Math.ceil((d.lastY - (box.bottom - EDGE)) / 3));
    if (dy) {
      if (d.scroller) d.scroller.scrollTop += dy;
      else window.scrollBy(0, dy);
    }

    // Keep the row under the pointer. Its layout position moves with scrolling, so measure it without the transform.
    const desiredTop = d.startTop + (d.lastY - d.startY);
    const layoutTop = d.row.getBoundingClientRect().top - d.translate;
    d.translate = desiredTop - layoutTop;
    d.row.style.transform = `translateY(${d.translate}px)`;

    // The new index is the number of other rows whose centre is above the dragged row's centre.
    const centre = desiredTop + d.height / 2;
    let above = 0;
    const rows = list.current?.children;
    if (rows) {
      for (let j = 0; j < rows.length; j++) {
        if (j === d.from) continue;
        const r = rows[j]!.getBoundingClientRect();
        if (r.top + r.height / 2 < centre) above++;
      }
    }
    d.target = above;

    // Keep scrolling while the pointer rests near an edge.
    if (dy) d.frame = requestAnimationFrame(tick);
  };

  const end = (e: PointerEvent, commit: boolean) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    if (d.frame != null) cancelAnimationFrame(d.frame);
    drag.current = null;
    d.row.style.transform = '';
    d.row.removeAttribute('data-dragging');
    if (d.handle.hasPointerCapture(d.pointerId)) d.handle.releasePointerCapture(d.pointerId);
    if (commit && d.target !== d.from) moveRef.current(d.from, d.target);
  };

  return {
    handleProps: (index) => ({
      'data-handle': true,
      onPointerDown: (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const handle = e.currentTarget as HTMLElement;
        const row = list.current?.children[index] as HTMLElement | undefined;
        if (!row || drag.current) return;
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        const top = row.getBoundingClientRect().top;
        drag.current = {
          pointerId: e.pointerId, from: index, row, handle, scroller: scrollerOf(row), startTop: top, startY: e.clientY,
          height: row.getBoundingClientRect().height, lastY: e.clientY, translate: 0, target: index, frame: null,
        };
        row.setAttribute('data-dragging', '');
        tick();
      },
      onPointerMove: (e) => {
        const d = drag.current;
        if (!d || e.pointerId !== d.pointerId) return;
        d.lastY = e.clientY;
        if (d.frame == null) d.frame = requestAnimationFrame(tick);
      },
      onPointerUp: (e) => end(e, true),
      onPointerCancel: (e) => end(e, false),
      onKeyDown: (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const to = index + (e.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= count) return;
        focusAfter.current = to;
        moveRef.current(index, to);
      },
    }),
  };
}
