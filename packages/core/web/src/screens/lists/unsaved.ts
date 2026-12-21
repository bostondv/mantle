// Items typed into a list's add field that the server never accepted (offline, or the request kept failing). They stay on
// the list as "Not saved" rows until a retry works or the person discards them, so typed text is never lost. Kept in
// localStorage too, so closing the app doesn't lose them either.
import { signal } from '@preact/signals';

export interface Unsaved {
  id: string;
  list: string;
  title: string;
  /** A subtask: the id of the parent it was typed under. */
  parent?: string;
  /** The request is still going (the list hadn't loaded, so there was no optimistic row to show). Never persisted. */
  saving?: boolean;
}

const KEY = 'fd:unsaved-items';

function load(): Unsaved[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is Unsaved => !!x && typeof x.id === 'string' && typeof x.list === 'string' && typeof x.title === 'string') : [];
  } catch {
    return [];
  }
}

export const unsaved = signal<Unsaved[]>(load());

function set(next: Unsaved[]) {
  unsaved.value = next;
  try {
    if (next.length) localStorage.setItem(KEY, JSON.stringify(next.map(({ id, list, title, parent }) => ({ id, list, title, ...(parent ? { parent } : {}) }))));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: kept for this visit only */
  }
}

let seq = 0;
export function keepUnsaved(list: string, title: string, saving = false, parent?: string): Unsaved {
  const u: Unsaved = { id: `unsaved-${Date.now()}-${++seq}`, list, title, ...(parent ? { parent } : {}), ...(saving ? { saving } : {}) };
  set([...unsaved.peek(), u]);
  return u;
}
/** A kept item whose request failed after all: back to a plain "Not saved" row. */
export function settleUnsaved(id: string) {
  set(unsaved.peek().map((u) => (u.id === id ? { id: u.id, list: u.list, title: u.title, ...(u.parent ? { parent: u.parent } : {}) } : u)));
}
export function dropUnsaved(id: string) {
  set(unsaved.peek().filter((u) => u.id !== id));
}
