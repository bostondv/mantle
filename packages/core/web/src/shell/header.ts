// Per-screen page header (the top bar). A screen calls usePageHeader({...}) in its component; the shell reads it.
// Without a call the shell shows a default title for the route.
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/** One trailing icon button of the phone top bar (see `PageHeader.phoneActions`). */
export interface PhoneAction {
  /** Lucide icon name. */
  icon: string;
  /** Accessible name (icon-only). */
  label: string;
  onClick?: () => void;
  /** Renders a link instead of a button. */
  href?: string;
  /** Small dot on the icon: a filter is active. */
  badge?: boolean;
  /** The button opens a sheet or menu. */
  haspopup?: 'dialog' | 'menu';
  /** Waiting on the server: the button shows a spinner and ignores taps. */
  loading?: boolean;
}

export interface PageHeader {
  /** Big title, e.g. "October 2026". Default: derived from the route ("Today" shows the date). */
  title?: string;
  /** Lighter text after the title on wide screens, e.g. "Week 42". */
  sub?: string;
  /** Right of the title: a Segmented, Buttons... Rendered on wide screens; on phones place your own toolbar in the screen. */
  actions?: ComponentChildren;
  /**
   * Phones: up to two trailing icon buttons (a filter, an overflow, a create action the Add menu doesn't cover). They
   * hide together with the title when the bar collapses on scroll. Controls that are not icons belong in a
   * `ControlRow` inside the screen. `actions` stay wide-only.
   */
  phoneActions?: PhoneAction[];
  /**
   * The home header: the mantle wordmark (phones: in place of the title; wide: beside the date), and on phones the
   * weather chip as the trailing action. Today only.
   */
  brand?: boolean;
  /** Phones: show a back button to this path instead of the menu button. */
  back?: string;
  /** Screen draws its own header: the shell renders no top bar (mock `data-custom`). */
  hidden?: boolean;
  /**
   * Wide screens: the content area is exactly the viewport below the top bar (no document scroll) and the screen's
   * root element fills it. Give the root `display: flex/grid` with `min-height: 0` children that scroll inside. Phones ignore it.
   */
  fill?: boolean;
  /** No rail, tab bar or top bar at all (cook mode, screensaver). */
  bare?: boolean;
}

export const pageHeader = signal<PageHeader>({});

/**
 * Sets the top bar for the current screen; resets on unmount. Pass a stable-ish object: it is re-applied when
 * title/sub/back/hidden/bare change. `actions` JSX is applied on each render of the screen.
 */
export function usePageHeader(h: PageHeader): void {
  // Each caller owns one entry; the most recently mounted owner wins. While routes swap, the old screen can render
  // (and set its header) after the new one mounted, so a plain "last write wins" left stale actions on screen.
  // Layout effects: the header changes in the same frame as the screen (plain effects run after paint, so the old
  // screen's title and buttons showed for a frame next to the new screen).
  const owner = useRef<Owner | null>(null);
  if (!owner.current) owner.current = { h };
  useLayoutEffect(() => {
    owner.current!.h = h;
    if (owners[owners.length - 1] === owner.current) pageHeader.value = h;
  });
  useLayoutEffect(() => {
    const o = owner.current!;
    owners.push(o);
    pageHeader.value = o.h;
    return () => {
      const i = owners.indexOf(o);
      if (i >= 0) owners.splice(i, 1);
      pageHeader.value = owners[owners.length - 1]?.h ?? {};
    };
  }, []);
}

interface Owner {
  h: PageHeader;
}
/** Mounted usePageHeader callers, oldest first. */
const owners: Owner[] = [];

/**
 * Phones: scrolls the page without the collapsing top bar reacting (an arrival jump or a "Today" button is not the
 * reader scrolling down). The bar stays as it is for the length of the scroll.
 */
export const quietScroll = { until: 0 };
export function scrollPageTo(top: number, smooth = false): void {
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animate = smooth && !reduced;
  quietScroll.until = performance.now() + (animate ? 900 : 120);
  window.scrollTo({ top: Math.max(0, top), behavior: animate ? 'smooth' : 'auto' });
}
