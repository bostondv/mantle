// On-screen keyboard. While an editable element has focus and the visual viewport is more than 150 px shorter than the
// window, <html> gets `kb-open`: global.css slides the tab bar out of view. The document scrolls the focused field into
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
    const open = isEditable(document.activeElement) && !!vv && vv.scale === 1 && vv.height < window.innerHeight - KEYBOARD_PX;
    document.documentElement.classList.toggle('kb-open', open);
    // keyboard height: full sheets pad their scrolling body by it so the focused field can scroll clear
    document.documentElement.style.setProperty('--kb-h', open && vv ? `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px` : '0px');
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
  window.addEventListener('resize', update);
  return () => {
    clearTimeout(settle);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    vv?.removeEventListener('resize', onViewport);
    window.removeEventListener('resize', update);
    document.documentElement.classList.remove('kb-open');
  };
}
