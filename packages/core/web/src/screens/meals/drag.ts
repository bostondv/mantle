import styles from './Meals.module.css';
import { drag, startPress as press } from '../../lib/press-drag.ts';

// Press-and-drag for planned meals: the mechanics (hold delay, ghost, auto-scroll, Escape) are lib/press-drag.ts.
// Drop targets are elements with data-mslot="YYYY-MM-DD|meal". Meals.tsx reads `drag` to dim the source and light up the slots.

export const SLOT_ATTR = 'data-mslot';
export { drag };

/** The slot key under a point (the ghost has pointer-events: none). */
function slotAt(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y);
  return el?.closest(`[${SLOT_ATTR}]`)?.getAttribute(SLOT_ATTR) ?? null;
}

/** The dragged dish as a compact pill (thumbnail or emoji + title), not a copy of the card: a card-sized ghost hides the slots it is dropped on. */
function makeGhost(el: HTMLElement): HTMLElement {
  const g = document.createElement('div');
  g.className = styles.ghost!;
  g.setAttribute('aria-hidden', 'true');
  const thumb = document.createElement('span');
  thumb.className = styles.ghostThumb!;
  const img = el.querySelector('img');
  if (img?.getAttribute('src')) {
    const i = document.createElement('img');
    i.src = img.getAttribute('src')!;
    i.alt = '';
    thumb.appendChild(i);
  } else {
    thumb.textContent = (el.querySelector<HTMLElement>(`.${styles.thumb}`)?.textContent ?? '').trim() || '🍴';
  }
  const title = document.createElement('b');
  title.textContent = (el.querySelector('b')?.textContent ?? '').trim() || 'Meal';
  g.append(thumb, title);
  return g;
}

/**
 * pointerdown on a draggable dish. `id` identifies it; `onDrop(slotKey)` runs when it is released over a slot.
 * Presses that start on a [data-nodrag] control are left alone.
 */
export function startPress(e: PointerEvent, id: string, onDrop: (slot: string) => void) {
  press(e, id, { resolve: slotAt, ghost: makeGhost, onDrop });
}
