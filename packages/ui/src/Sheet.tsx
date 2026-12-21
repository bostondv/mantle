import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from './Button.tsx';
import { IconButton } from './IconButton.tsx';

// Unique across render roots (confirmSheet renders its own root, where useId would repeat the main root's ids).
let sheetSeq = 0;
/** When a sheet last closed: one that opens within SWAP_MS of that replaces it (the Add menu handing over to its sheet), so it fades in instead of rising again. */
let lastSheetClosedAt = -1e9;
const SWAP_MS = 400;

/**
 * Modal sheet built on <dialog>: a centred card on wide screens, a bottom sheet below 700 px. Opens when mounted
 * and closes when unmounted, so render it conditionally (SheetHost does this for registered sheets). Esc, the close
 * button and a click on the scrim all call `onClose`. Focus moves into the sheet (to an `autofocus` field if there
 * is one) and returns to the opener afterwards.
 *
 *   <Sheet title="New event" onClose={close} footer={<Button variant="primary">Save</Button>}>...</Sheet>
 *
 * Toasts render below an open dialog, so fire them after `onClose()`.
 *
 * `size="full"` is the edit/create surface: on a phone it fills the screen from just under the status bar down over the
 * tab bar; on wider screens it is a tall centred card (880 px). The header is only Close (left) and the title, the body
 * scrolls, and the footer is pinned to the bottom (safe-area padding included). While the on-screen keyboard is up
 * (`html.kb-open`, see shell/keyboard.ts) the footer is hidden and the body gets keyboard-height padding, so the focused
 * field can always scroll clear of the keyboard; iOS Safari keeps fixed elements on the layout viewport, so a pinned
 * footer would otherwise end up behind the keyboard. `phoneFull` makes a md/lg sheet a full sheet on phones only.
 *
 * `dirty` guards user-initiated closes (Close button, Esc, scrim): a "Leave without saving?" confirm appears first.
 * Closing from code (after a save) calls the parent's own handler and is never guarded.
 */
/** Positions an anchored popover's panel under its anchor (right edges aligned when that fits better), above it when there is no
 * room below, and always inside the viewport. */
function placeBelow(d: HTMLDialogElement, anchor: HTMLElement) {
  const panel = d.querySelector<HTMLElement>('.fd-sheet-panel');
  if (!panel) return;
  d.classList.add('fd-sheet-anchored');
  const a = anchor.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 8;
  const left = Math.max(gap, Math.min(a.left + p.width > vw - gap ? a.right - p.width : a.left, vw - p.width - gap));
  const below = a.bottom + gap;
  const top = below + p.height <= vh - gap ? below : Math.max(gap, a.top - gap - p.height);
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

export function Sheet({
  title,
  onClose,
  children,
  footer,
  size = 'md',
  variant = 'center',
  subtitle,
  dirty = false,
  leave = null,
  phoneFull = false,
  anchor = null,
  class: cls,
}: {
  title: string;
  onClose: () => void;
  children?: ComponentChildren;
  /** Action row pinned to the bottom (right-aligned buttons). */
  footer?: ComponentChildren;
  /** md = 560 px, lg = 760 px, wide card; full = tall edit surface (see above). */
  size?: 'md' | 'lg' | 'full';
  /** Small line under the title (full sheets). */
  subtitle?: string;
  /** Unsaved edits: closing by Close, Esc or the scrim asks "Leave without saving?" first. */
  dirty?: boolean;
  /** Shows the same "Leave without saving?" confirm for a navigation the page intercepted (browser back): Leave runs `proceed`. */
  leave?: { proceed: () => void; cancel: () => void } | null;
  /** Phones only: behave like size="full". */
  phoneFull?: boolean;
  /** 'popover' sits beside the nav rail on wide screens (the Add menu). Same bottom sheet on phones. */
  variant?: 'center' | 'popover';
  /** Wide screens, popover only: drop the menu from this element (the chip that opened it) instead of beside the nav rail. */
  anchor?: HTMLElement | null;
  class?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useRef(`fd-sheet-t${++sheetSeq}`).current;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [asking, setAsking] = useState(false);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const requestClose = () => (dirtyRef.current ? setAsking(true) : closeRef.current());

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement as HTMLElement | null;
    // decided here, not while rendering: the sheet that is being replaced unmounts (and stamps lastSheetClosedAt) in the same commit, before this effect
    if (performance.now() - lastSheetClosedAt < SWAP_MS) d.classList.add('fd-sheet-swap');
    if (!d.open) d.showModal();
    if (anchor && variant === 'popover' && matchMedia('(min-width: 701px)').matches) placeBelow(d, anchor);
    // Focus an `autofocus` field if the sheet has one; otherwise the sheet itself (no on-screen keyboard pop-up).
    // preventScroll: the panel starts off screen (fd-rise from translateY(100%)), and focusing inside it would otherwise scroll
    // the dialog (overflow: hidden is still programmatically scrollable) to bring it into view, shifting the whole sheet.
    (d.querySelector<HTMLElement>('[autofocus]') ?? d).focus({ preventScroll: true });
    return () => {
      lastSheetClosedAt = performance.now();
      // This runs a tick after the close. A keyboard user may already have moved on (e.g. to the heading a menu's choice just
      // revealed) and must keep their focus: close() and the opener restore below would both pull it back to the opener.
      const moved = document.activeElement;
      const keep = moved && moved !== document.body && !d.contains(moved) ? (moved as HTMLElement) : null;
      if (d.open) d.close();
      if (keep) {
        if (document.activeElement !== keep && document.contains(keep)) keep.focus();
      } else if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  return (
    <>
    <dialog
      ref={ref}
      class={`fd-sheet fd-sheet-${size} fd-sheet-${variant}${phoneFull ? ' fd-sheet-pfull' : ''}${cls ? ` ${cls}` : ''}`}
      aria-labelledby={titleId}
      tabIndex={-1}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onClick={(e) => {
        // a click on the dialog box itself (outside the inner panel) is a click on the scrim
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div class="fd-sheet-panel">
        <header class="fd-sheet-head">
          <div class="fd-sheet-ttl">
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <small role="status">{subtitle}</small> : null}
          </div>
          <IconButton icon="x" aria-label="Close" onClick={requestClose} />
        </header>
        <div class="fd-sheet-body">{children}</div>
        {footer ? <footer class="fd-sheet-foot">{footer}</footer> : null}
      </div>
    </dialog>
    {asking || leave ? (
      <Sheet
        title="Leave without saving?"
        onClose={() => (leave ? leave.cancel() : setAsking(false))}
        footer={
          <>
            <Button size="lg" onClick={() => (leave ? leave.cancel() : setAsking(false))}>
              Keep editing
            </Button>
            <Button size="lg" variant="danger" onClick={() => (leave ? leave.proceed() : closeRef.current())}>
              Leave
            </Button>
          </>
        }
      >
        <p class="fd-sheet-note">Your changes haven’t been saved yet.</p>
      </Sheet>
    ) : null}
    </>
  );
}
