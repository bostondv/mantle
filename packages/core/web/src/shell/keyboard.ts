// On-screen keyboard. While an editable element has focus and the visual viewport is more than 150 px shorter than the
// window, <html> gets `kb-open` and the visible area as `--vv-top` / `--vv-h`: global.css slides the tab bar out of view,
// and sheets and popovers fit themselves into that area (the keyboard covers fixed elements otherwise). The document scrolls the focused field into
// view itself; after the viewport settles we scroll it once more, as a fallback. That fallback runs once per focus: the
// viewport also resizes while the user scrolls with the keyboard up, and re-revealing then would scroll them back up.

const KEYBOARD_PX = 150;
const NOT_TEXT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'];

export function isEditable(el: Element | null): el is HTMLElement {
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return !el.readOnly && !el.disabled && !NOT_TEXT.includes(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

/** Installs the listeners. Returns the cleanup. */
export function installKeyboard(): () => void {
  const vv = window.visualViewport;
  let settle: ReturnType<typeof setTimeout> | undefined;
  // the field already brought into view for the current focus
  let revealed: Element | null = null;

  const update = () => {
    const root = document.documentElement;
    // some iOS versions shrink innerHeight along with the visual viewport; the root's clientHeight stays put. Read last:
    // it can force a layout.
    const open = isEditable(document.activeElement) && !!vv && vv.scale === 1 && vv.height < Math.max(window.innerHeight, root.clientHeight) - KEYBOARD_PX;
    root.classList.toggle('kb-open', open);
    if (open) {
      root.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
      root.style.setProperty('--vv-h', `${Math.round(vv.height)}px`);
    } else {
      root.style.removeProperty('--vv-top');
      root.style.removeProperty('--vv-h');
    }
  };
  // the keyboard animates in or out after focus moves, so the viewport is checked again when it settles
  const reveal = () => {
    const el = document.activeElement;
    if (!isEditable(el) || el === revealed) return;
    revealed = el;
    // A box taller than what the keyboard leaves (a long note) is left alone: "nearest" would align its far edge and
    // scroll past the caret, which the browser already keeps in view while typing.
    if (vv && el.getBoundingClientRect().height > vv.height) return;
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const onViewport = () => {
    update();
    clearTimeout(settle);
    settle = setTimeout(reveal, 120);
  };
  const onFocusOut = () => setTimeout(update, 50);
  const onFocusIn = () => {
    revealed = null;
    update();
  };

  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  vv?.addEventListener('resize', onViewport);
  // iOS pans the visual viewport over the page while the keyboard is up: follow it, without revealing again
  vv?.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  return () => {
    clearTimeout(settle);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    vv?.removeEventListener('resize', onViewport);
    vv?.removeEventListener('scroll', update);
    window.removeEventListener('resize', update);
    document.documentElement.classList.remove('kb-open');
  };
}
