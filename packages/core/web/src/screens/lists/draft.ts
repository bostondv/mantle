// The blank row that Enter opens under an item being edited (DraftRow.tsx). It is local until it has text: there is no server item
// for it. One at a time. `after` is the row it sits under (an id that may still be a tmp- id of an add in flight: realIdOf).
import { signal } from '@preact/signals';

export interface Draft {
  list: string;
  after: string;
  /** a subtask draft: its parent */
  parent?: string;
  /** which draft this is: each new one is a new row (a fresh editor) */
  n: number;
}

export const draft = signal<Draft | null>(null);
/** What has been typed in the open draft, so a row that remounts (it moved to another aisle) keeps it. */
export const typed = { text: '' };

let count = 0;
export function openDraft(list: string, after: string, parent?: string) {
  typed.text = '';
  draft.value = { list, after, ...(parent ? { parent } : {}), n: ++count };
}
/** The next draft, under the item just added. */
export function nextDraft(d: Draft, after: string) {
  typed.text = '';
  draft.value = { ...d, after, n: ++count };
}
export function closeDraft() {
  typed.text = '';
  draft.value = null;
}
