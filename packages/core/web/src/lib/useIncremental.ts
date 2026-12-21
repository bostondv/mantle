// Draw a long list a page at a time. `count` is how many of `total` items to render; put `sentinelRef` on an empty element
// right after the last rendered one and more arrive when it nears the screen. The observer is only armed once the first screen
// has settled (two frames after `ready`), so a short first page cannot cascade into "load everything" while it mounts.
// Keep a "Show more" button (`more`) next to the sentinel for keyboard and screen-reader users.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

export interface IncrementalOptions {
  /** items drawn first: a screen or two at every size */
  first: number;
  /** items added each time the end comes into view */
  step: number;
  /** false while the first screen is still loading (skeletons, a scroll to today): nothing is added until it is true */
  ready?: boolean;
  /** when this changes (a new search or filter) the count starts over */
  resetKey?: unknown;
  /** how far before the end to start adding, in px */
  margin?: number;
}

/** The ancestor that really scrolls: one with overflow auto that is clipping content now. A box that grows with its content
 *  (overflow auto but no fixed height) is not it: as the observer's root it would be as tall as the whole list. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p;
  }
  return null;
}

export function useIncremental(total: number, { first, step, ready = true, resetKey, margin = 400 }: IncrementalOptions) {
  const [n, setN] = useState(first);
  const [armed, setArmed] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const count = Math.min(n, total);
  const hasMore = count < total;

  useEffect(() => setN(first), [resetKey, first]);

  useEffect(() => {
    if (!ready) return setArmed(false);
    let b = 0;
    const a = requestAnimationFrame(() => {
      b = requestAnimationFrame(() => setArmed(true));
    });
    return () => {
      cancelAnimationFrame(a);
      cancelAnimationFrame(b);
    };
  }, [ready, resetKey]);

  const more = useCallback(() => setN((c) => c + step), [step]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!armed || !hasMore || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && more(), { root: scrollParent(el), rootMargin: `${margin}px 0px` });
    io.observe(el);
    return () => io.disconnect();
    // re-observe after every page: a sentinel that is still on screen reports again
  }, [armed, hasMore, count, more, margin]);

  return { count, hasMore, more, sentinelRef };
}
