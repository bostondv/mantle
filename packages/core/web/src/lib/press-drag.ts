import { signal } from '@preact/signals';
import pillStyles from './PressDrag.module.css';

// Press-and-drag, shared by Meals (dishes onto slots) and Lists (items and lists reordered). Pointer Events: HTML5 drag and
// drop does not work with touch on iOS. Touch: hold ~280 ms to pick the thing up (moving more than 8 px first is a scroll and
// cancels). Mouse and pen: drag after 6 px. While it is lifted a ghost follows the pointer, the page or the nearest scrolling
// ancestor auto-scrolls at its edges, Escape cancels, and the click that follows a drag is swallowed.
// What the pointer is over is the caller's `resolve(x, y)`: a key string (a meal slot, a gap between rows) or null.
// Screens read the `drag` signal ({ id, over }) to dim the source and show the target.

const HOLD_MS = 280;
const TOUCH_SLOP = 8;
const MOUSE_SLOP = 6;
const EDGE = 60;
const MAX_SCROLL = 18;

/** Marks buttons inside a draggable that must keep their own press (Change, Clear). */
export const NO_DRAG_ATTR = 'data-nodrag';

/** The drag in progress: the dragged thing's id and the key under the pointer (null = none). */
export const drag = signal<{ id: string; over: string | null } | null>(null);

interface Press {
  id: string;
  el: HTMLElement;
  pointerId: number;
  touch: boolean;
  x0: number;
  y0: number;
  x: number;
  y: number;
  timer: number;
  active: boolean;
  ghost: HTMLElement | null;
  /** where the ghost's fixed origin sits: (0, 0) in <body>, the dialog's corner inside an open modal sheet */
  /** anchored ghost: the row's left edge and where in the row the press landed (y) */
  rowX: number;
  grabY: number;
  gx: number;
  gy: number;
  raf: number;
  /** the scrolling list the thing sits in (the wide Meals schedule), null = the page scrolls */
  scroller: HTMLElement | null;
  opts: PressOptions;
}

export interface PressOptions {
  /** The target key under a point (the ghost has pointer-events: none), or null for none. */
  resolve: (x: number, y: number) => string | null;
  /** The element that follows the pointer, built from the pressed element. Must not take pointer events. */
  ghost: (el: HTMLElement) => HTMLElement;
  /** Runs when it is released over a target. */
  onDrop: (key: string) => void;
  /** The ghost is a copy of the pressed row: it keeps the row's place and the grab point, and follows the pointer by how far it moved (not centred on it). */
  anchor?: boolean;
}

let press: Press | null = null;

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function setOver(over: string | null) {
  const d = drag.peek();
  if (d && d.over !== over) drag.value = { ...d, over };
}

/** The part of the viewport the page shows through: below the sticky top bar, above the floating tab bar. */
function viewport(): { top: number; bottom: number } {
  const header = document.querySelector('header');
  const tabbar = document.querySelector<HTMLElement>('[data-tabbar]');
  const top = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  const tb = tabbar?.getBoundingClientRect();
  return { top, bottom: tb && tb.height > 0 ? tb.top : window.innerHeight };
}

/** The nearest ancestor that scrolls on its own (the wide Meals schedule, a sheet), else null: the page scrolls. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let a = el.parentElement; a; a = a.parentElement) {
    const o = getComputedStyle(a).overflowY;
    if ((o === 'auto' || o === 'scroll') && a.scrollHeight > a.clientHeight) return a;
  }
  return null;
}

function frame() {
  const p = press;
  if (!p?.active) return;
  const box = p.scroller?.getBoundingClientRect();
  const { top, bottom } = box ? { top: box.top, bottom: box.bottom } : viewport();
  let dy = 0;
  if (p.y < top + EDGE) dy = -Math.min(1, (top + EDGE - p.y) / EDGE) * MAX_SCROLL;
  else if (p.y > bottom - EDGE) dy = Math.min(1, (p.y - (bottom - EDGE)) / EDGE) * MAX_SCROLL;
  if (dy) {
    if (p.scroller) p.scroller.scrollTop += dy;
    else window.scrollBy(0, dy);
    setOver(p.opts.resolve(p.x, p.y));
  }
  p.raf = requestAnimationFrame(frame);
}

/** Touch: the pill rides this far above the finger so the slot being aimed at stays visible. Mouse: it trails the pointer. */
const TOUCH_LIFT = 48;
const MOUSE_OFFSET = 14;
const GHOST_MARGIN = 8;

function place(p: Press, lifted: boolean) {
  const g = p.ghost;
  if (!g) return;
  const w = g.offsetWidth;
  const h = g.offsetHeight;
  if (p.opts.anchor) {
    const x = p.rowX + (p.x - p.x0);
    const y = p.y - p.grabY;
    g.style.transform = `translate3d(${x - p.gx}px, ${y - p.gy}px, 0) scale(${lifted ? 1.02 : 1})`;
    return;
  }
  const maxX = window.innerWidth - w - GHOST_MARGIN;
  const x = p.touch ? p.x - w / 2 : p.x + MOUSE_OFFSET;
  const y = p.touch ? p.y - TOUCH_LIFT - h : p.y + MOUSE_OFFSET;
  g.style.transform = `translate3d(${Math.max(GHOST_MARGIN, Math.min(x, maxX)) - p.gx}px, ${Math.max(GHOST_MARGIN, y) - p.gy}px, 0) scale(${lifted ? 1.04 : 1})`;
}

function begin(p: Press) {
  if (p.active) return;
  p.active = true;
  p.scroller = scrollParent(p.el);
  if (p.opts.anchor) {
    const r = p.el.getBoundingClientRect();
    p.rowX = r.left;
    p.grabY = p.y0 - r.top;
  }
  const g = p.opts.ghost(p.el);
  g.style.transition = 'none'; // it starts exactly where it is, then follows (the transition comes on after the first placement)
  // a modal sheet is in the top layer, above anything in <body>: the ghost goes inside it (a transformed or clipped
  // ancestor moves the fixed origin, which gx/gy account for)
  (document.querySelector('dialog[open]') ?? document.body).appendChild(g);
  const origin = g.getBoundingClientRect();
  p.gx = origin.left;
  p.gy = origin.top;
  p.ghost = g;
  place(p, false);
  void g.offsetWidth; // commit that first placement before any transition
  g.style.transition = reduced() ? 'none' : 'transform .12s ease';
  requestAnimationFrame(() => place(p, true));
  document.documentElement.style.userSelect = 'none';
  (document.documentElement.style as CSSStyleDeclaration & { webkitUserSelect: string }).webkitUserSelect = 'none';
  if (p.touch) navigator.vibrate?.(10);
  drag.value = { id: p.id, over: p.opts.resolve(p.x, p.y) };
  p.raf = requestAnimationFrame(frame);
}

function finish(drop: boolean) {
  const p = press;
  if (!p) return;
  press = null;
  clearTimeout(p.timer);
  cancelAnimationFrame(p.raf);
  removeEventListener('pointermove', onMove);
  removeEventListener('pointerup', onUp);
  removeEventListener('pointercancel', onCancel);
  removeEventListener('keydown', onKey, true);
  removeEventListener('contextmenu', stop, true);
  if (!p.active) return;
  p.ghost?.remove();
  document.documentElement.style.userSelect = '';
  (document.documentElement.style as CSSStyleDeclaration & { webkitUserSelect: string }).webkitUserSelect = '';
  const over = drag.peek()?.over ?? null;
  drag.value = null;
  // the click that follows a drag must not open the recipe, the sheet or tick the item
  const block = (e: Event) => {
    if (!p.el.contains(e.target as Node)) return; // a later tap elsewhere (Undo) is not that click
    e.preventDefault();
    e.stopPropagation();
  };
  addEventListener('click', block, true);
  setTimeout(() => removeEventListener('click', block, true), 350);
  if (drop && over) p.opts.onDrop(over);
}

const stop = (e: Event) => e.preventDefault();

function onMove(e: PointerEvent) {
  const p = press;
  if (!p || e.pointerId !== p.pointerId) return;
  p.x = e.clientX;
  p.y = e.clientY;
  if (!p.active) {
    const moved = Math.hypot(p.x - p.x0, p.y - p.y0);
    if (p.touch) {
      if (moved > TOUCH_SLOP) finish(false); // it is a scroll
    } else if (moved > MOUSE_SLOP) begin(p);
    return;
  }
  place(p, true);
  setOver(p.opts.resolve(p.x, p.y));
}

function onUp(e: PointerEvent) {
  if (press && e.pointerId === press.pointerId) finish(true);
}

function onCancel(e: PointerEvent) {
  if (press && e.pointerId === press.pointerId) finish(false);
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && press) {
    e.preventDefault();
    finish(false);
  }
}

/** Once something is lifted, the finger must not scroll the page (non-passive, registered up front for iOS). */
if (typeof window !== 'undefined') {
  addEventListener('touchmove', (e) => press?.active && e.cancelable && e.preventDefault(), { passive: false });
}

/**
 * pointerdown on a draggable element (`e.currentTarget`). `id` identifies it. Presses that start on a [data-nodrag] control
 * are left alone.
 */
export function startPress(e: PointerEvent, id: string, opts: PressOptions) {
  if (press || (e.pointerType === 'mouse' && e.button !== 0) || !e.isPrimary) return;
  const el = e.currentTarget as HTMLElement;
  if ((e.target as Element).closest(`[${NO_DRAG_ATTR}]`)) return;
  const touch = e.pointerType === 'touch';
  const p: Press = { id, el, pointerId: e.pointerId, touch, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, timer: 0, active: false, ghost: null, rowX: 0, grabY: 0, gx: 0, gy: 0, raf: 0, scroller: null, opts };
  press = p;
  if (touch) p.timer = window.setTimeout(() => press === p && begin(p), HOLD_MS);
  addEventListener('pointermove', onMove);
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', onCancel);
  addEventListener('keydown', onKey, true);
  if (touch) addEventListener('contextmenu', stop, true);
}

/**
 * The gap a point is nearest to among `rows` (a list's rows in order): "before row i" is gap i, "after the last" is gap
 * rows.length. A row's top half (by `y`) is the gap before it, its bottom half the gap after. Rows far from the point lose
 * to near ones, so a pointer between columns or past the ends still finds a gap. Null when there are no rows.
 */
export function gapAt(rows: HTMLElement[], x: number, y: number): number | null {
  let best = -1;
  let bestD = Infinity;
  let bestRect: DOMRect | null = null;
  rows.forEach((r, i) => {
    const b = r.getBoundingClientRect();
    const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
    const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
    const d = Math.hypot(dx, dy);
    if (d < bestD) {
      bestD = d;
      best = i;
      bestRect = b;
    }
  });
  if (best < 0 || !bestRect) return null;
  const r = bestRect as DOMRect;
  return y < r.top + r.height / 2 ? best : best + 1;
}

/** `gap` as a drag key, or null when dropping there changes nothing (the gaps just before and after row `from`). */
export function gapKey(gap: number | null, from: number): string | null {
  return gap === null || gap === from || gap === from + 1 ? null : String(gap);
}

/** The final index of the row moved from `from` into `gap` (a key from gapKey). */
export function gapTarget(gap: number, from: number): number {
  return gap > from ? gap - 1 : gap;
}

/** A compact pill that follows the pointer: an optional leading glyph and a title. Styled by PressDrag.module.css. */
export function pillGhost(title: string, glyph?: string): HTMLElement {
  const g = document.createElement('div');
  g.className = pillStyles.ghost!;
  g.setAttribute('aria-hidden', 'true');
  if (glyph) {
    const s = document.createElement('span');
    s.textContent = glyph;
    g.appendChild(s);
  }
  const b = document.createElement('b');
  b.textContent = title;
  g.appendChild(b);
  return g;
}
