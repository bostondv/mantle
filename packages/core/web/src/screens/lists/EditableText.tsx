// A line of text that edits where it is: one element that never changes, so there is no box, no shift and no resize. Tapping
// it turns on contenteditable and puts the caret at the tap point; Enter or leaving it saves, Escape puts the old text back.
// Up at the start or Down at the end of the text opens the title of the row above or below instead. Tab and Shift+Tab go to
// `onIndent` (the row becomes a subtask of the row above, or leaves it) and editing goes on in the same field.
// The element's text is set from `value` by hand (not as a Preact child), because the browser rewrites the text node while
// someone types and a vdom child would then point at a node that is gone.
//
// contenteditable="plaintext-only" (Chrome 106, WebKit) takes plain text only; where it is missing the element falls back to
// "true" and every paste is inserted as plain text.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { pastedLines } from './lines.ts';

let mode: 'plaintext-only' | 'true' = 'plaintext-only';

/**
 * The collapsed range at the character edge nearest a point, measured from the text itself. Rows are user-select: none while
 * they are not being edited, and then caretRangeFromPoint answers 0 (WebKit) or the end (Chrome) for any point, so the offset
 * comes from each character's box: the line the point is on, then the first character whose middle is right of it.
 */
function rangeIn(e: HTMLElement, x: number, y: number): Range | null {
  const t = e.firstChild;
  if (!t || t.nodeType !== 3 || e.childNodes.length !== 1) return null;
  const text = t as Text;
  const r = document.createRange();
  const boxes: Array<{ i: number; l: number; r: number; t: number; b: number }> = [];
  for (let i = 0; i < text.length; i++) {
    r.setStart(text, i);
    r.setEnd(text, i + 1);
    const q = r.getClientRects()[0];
    if (q && q.height > 0 && (q.width > 0 || text.data[i] !== ' ')) boxes.push({ i, l: q.left, r: q.right, t: q.top, b: q.bottom });
  }
  if (!boxes.length) return null;
  // the line: the boxes whose vertical span holds y, else the nearest line
  const dist = (q: { t: number; b: number }) => (y < q.t ? q.t - y : y > q.b ? y - q.b : 0);
  const best = Math.min(...boxes.map(dist));
  const line = boxes.filter((q) => dist(q) === best && Math.abs(q.t - boxes.find((o) => dist(o) === best)!.t) < 4);
  const at = line.find((q) => x < (q.l + q.r) / 2);
  const offset = at ? at.i : line[line.length - 1]!.i + 1;
  const out = document.createRange();
  out.setStart(text, offset);
  out.collapse(true);
  return out;
}

/** Single line: newlines and runs of spaces become one space. */
export const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Each editor's element and how to open it (at its start or end), so an arrow key can hand editing to the neighbouring row. */
const openers = new WeakMap<HTMLElement, (at: 'start' | 'end') => void>();

/** The title of the row above (dir -1) or below (dir 1) that can be edited, in page order. */
function neighbourTitle(from: HTMLElement, dir: -1 | 1): HTMLElement | null {
  const titles = Array.from(document.querySelectorAll<HTMLElement>('li[data-item] [data-title]:not([aria-disabled])'));
  const i = titles.indexOf(from);
  return i < 0 ? null : (titles[i + dir] ?? null);
}

/** The caret is collapsed at the start (or the end) of the text. */
function atEdge(e: HTMLElement, edge: 'start' | 'end'): boolean {
  const sel = getSelection();
  if (!sel || !sel.isCollapsed || !sel.anchorNode || !e.contains(sel.anchorNode)) return false;
  const r = document.createRange();
  r.selectNodeContents(e);
  r.setEnd(sel.anchorNode, sel.anchorOffset);
  const at = r.toString().length;
  return edge === 'start' ? at === 0 : at === (e.textContent ?? '').length;
}

/** The characters before the caret inside the element (its whole length when the caret is elsewhere). */
function caretAt(e: HTMLElement): number {
  const sel = getSelection();
  if (!sel || !sel.anchorNode || !e.contains(sel.anchorNode)) return (e.textContent ?? '').length;
  const r = document.createRange();
  r.selectNodeContents(e);
  r.setEnd(sel.anchorNode, sel.anchorOffset);
  return r.toString().length;
}

/** The caret `n` characters into the element's text (its end when `n` is past it). */
function placeCaret(e: HTMLElement, n: number) {
  const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  let left = n;
  let node = walker.nextNode() as Text | null;
  while (node && left > node.length) {
    left -= node.length;
    node = walker.nextNode() as Text | null;
  }
  const r = document.createRange();
  if (node) {
    r.setStart(node, left);
  } else {
    r.selectNodeContents(e);
    r.collapse(false);
  }
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

/** The characters before a range's start inside the element. */
function offsetOf(e: HTMLElement, at: Range): number {
  const r = document.createRange();
  r.selectNodeContents(e);
  r.setEnd(at.startContainer, at.startOffset);
  return r.toString().length;
}

export function EditableText({
  value,
  editing,
  onEdit,
  onCommit,
  label,
  class: cls,
  disabled,
  keyshortcuts,
  titleAttr,
  autoEdit,
  onLines,
  onType,
  onIndent,
}: {
  value: string;
  editing: boolean;
  /** Called when the text is tapped or activated from the keyboard. */
  onEdit: () => void;
  /**
   * Editing ended: the cleaned text, or null for Escape; `enter` when Enter ended it. The caller sets `editing` to false. Return
   * true when focus is moving on to another editor (Enter opened the next row), so the keyboard stays up.
   */
  onCommit: (text: string | null, enter: boolean) => boolean | void;
  /** Start editing when it appears (a new blank row). */
  autoEdit?: boolean;
  /** Several lines were pasted (one item each); editing ends. Without it a paste is one line. */
  onLines?: (lines: string[]) => void;
  /** The text changed while typing. */
  onType?: (text: string) => void;
  /**
   * Tab (outdent: Shift+Tab) while editing, with the title as typed. Returns whether the row moved; editing goes on either way,
   * and only a move re-renders the row (its focus is put back, with the caret, once it has).
   */
  onIndent?: (outdent: boolean, title: string) => boolean;
  /** Accessible name while editing. */
  label: string;
  class?: string;
  disabled?: boolean;
  keyshortcuts?: string;
  titleAttr?: boolean;
}) {
  const el = useRef<HTMLSpanElement>(null);
  const live = useRef(false); // editing, for the handlers that fire after the state changed
  const cancelled = useRef(false);
  const starter = useRef<((at: Range | null) => void) | null>(null);
  const moving = useRef(false); // an indent moved this row: its blur is not the end of editing
  const caret = useRef(0); // where the caret was when the indent was asked for

  useLayoutEffect(() => {
    const e = el.current;
    if (e && !live.current && e.textContent !== value) e.textContent = value;
  }, [value, editing]);

  const start = (at: Range | null) => {
    const e = el.current;
    if (!e || live.current || disabled) return;
    live.current = true;
    cancelled.current = false;
    // set here, in the tap's own event, so iOS shows the keyboard (an effect would run after the gesture)
    e.contentEditable = mode;
    if (e.contentEditable !== mode) {
      mode = 'true';
      e.contentEditable = 'true';
    }
    e.focus();
    // the caret goes into the text, not onto the element's edge: an edge caret (an arrow hand-off, a keyboard start) does not
    // move with End in WebKit
    placeCaret(e, at && e.contains(at.startContainer) ? offsetOf(e, at) : (e.textContent ?? '').length);
    onEdit();
  };
  starter.current = start; // the latest closure (disabled, onEdit) when an arrow opens this title

  useLayoutEffect(() => {
    const e = el.current;
    if (!e) return;
    openers.set(e, (at) => {
      const r = document.createRange();
      r.setStart(e, 0);
      r.collapse(true);
      starter.current?.(at === 'start' ? r : null);
    });
    return () => {
      openers.delete(e);
    };
  }, []);

  // an indent moved this row (a move can drop its focus): focus the title again, still editing, with the caret where it was
  useLayoutEffect(() => {
    if (!moving.current) return;
    moving.current = false;
    const e = el.current;
    if (!e || !live.current) return;
    e.focus();
    placeCaret(e, caret.current);
  });

  const finish = (enter = false): boolean => {
    const e = el.current;
    if (!e || !live.current) return false;
    live.current = false;
    const text = cancelled.current ? null : clean(e.textContent ?? '');
    e.textContent = text !== null && text ? text : value;
    return onCommit(text, enter) === true;
  };
  /** Enter: save, then leave the field unless the caller moved on to another editor (its focus then keeps the keyboard up). */
  const enter = (e: HTMLElement) => {
    if (!finish(true)) e.blur();
  };

  useLayoutEffect(() => {
    if (autoEdit) start(null);
  }, []);

  const attrs = { contenteditable: editing ? mode : undefined, enterkeyhint: editing ? 'done' : undefined } as object;
  return (
    <span
      ref={el}
      class={cls}
      data-title={titleAttr === false ? undefined : ''}
      {...attrs}
      role={editing ? 'textbox' : 'button'}
      aria-label={editing ? label : undefined}
      aria-disabled={disabled ? true : undefined}
      aria-keyshortcuts={editing ? undefined : keyshortcuts}
      tabIndex={disabled ? -1 : 0}
      data-nodrag={editing ? '' : undefined}
      onClick={(e) => {
        if (live.current || editing) return;
        // a tap puts the caret there; a keyboard activation (detail 0) goes to the end
        start(e.detail > 0 ? rangeIn(e.currentTarget, e.clientX, e.clientY) : null);
      }}
      onKeyDown={(e) => {
        if (!live.current) {
          if ((e.key === 'Enter' || e.key === ' ') && !e.altKey && !e.metaKey && !e.ctrlKey && e.target === e.currentTarget) {
            e.preventDefault();
            start(null);
          }
          return;
        }
        e.stopPropagation(); // arrows etc. belong to the text, not to the row's Alt+Arrow move
        if (e.key === 'Enter') {
          if (e.isComposing) return; // confirms an IME composition, not the line
          e.preventDefault();
          enter(e.currentTarget);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          cancelled.current = true;
          e.currentTarget.blur();
        } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
          // at the start (Up) or end (Down) of the text the arrow moves editing to the row above or below; inside the text it moves the caret
          const up = e.key === 'ArrowUp';
          const next = neighbourTitle(e.currentTarget, up ? -1 : 1);
          const open = next ? openers.get(next) : undefined;
          if (open && atEdge(e.currentTarget, up ? 'start' : 'end')) {
            e.preventDefault();
            open(up ? 'end' : 'start');
          }
        } else if (e.key === 'Tab' && onIndent && !e.altKey && !e.ctrlKey && !e.metaKey) {
          // Tab keeps the field: a row that can't move just stays as it is
          e.preventDefault();
          const at = caretAt(e.currentTarget);
          if (onIndent(e.shiftKey, clean(e.currentTarget.textContent ?? ''))) {
            caret.current = at;
            moving.current = true;
          }
        }
      }}
      onBeforeInput={(e) => {
        const t = (e as InputEvent).inputType;
        if (t === 'insertParagraph' || t === 'insertLineBreak') {
          e.preventDefault();
          enter(e.currentTarget);
        }
      }}
      onInput={onType ? (e) => onType(clean(e.currentTarget.textContent ?? '')) : undefined}
      onPaste={(e) => {
        e.preventDefault();
        const lines = onLines && live.current ? pastedLines(e) : null;
        if (lines && onLines) {
          // one item per line: the first replaces the text being edited, the caller adds the rest
          live.current = false;
          e.currentTarget.textContent = value;
          onLines(lines);
          e.currentTarget.blur();
          return;
        }
        const text = clean(e.clipboardData?.getData('text/plain') ?? '');
        if (text) document.execCommand('insertText', false, text);
      }}
      onBlur={() => {
        // the move of an indent can blur the field: that is not the end of editing (the layout effect focuses it again)
        if (!moving.current) finish();
      }}
    />
  );
}
