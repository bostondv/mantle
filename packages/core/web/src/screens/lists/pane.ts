// The docked task pane (wide Lists screen, 1000 px and up). `paneOn` is set by the Lists screen while it is mounted at that
// width; only then does opening a task select it into the pane. Everywhere else (phones, portrait tablets, Today, Calendar)
// a task opens as the `list-task` sheet. `seq` changes per selection so the pane remounts for another task but not when the
// same task moves to another list (`follow`).
import { signal } from '@preact/signals';
import type { TaskItem } from '@fd/shared';
import { openSheet } from '../../sheets.ts';

export interface PaneTask {
  listId: string;
  itemId: string;
  seq: number;
}

export const paneOn = signal(false);
export const paneTask = signal<PaneTask | null>(null);
let seq = 0;

export function openTask(item: Pick<TaskItem, 'id' | 'list_id'>) {
  if (paneOn.value) {
    if (paneTask.value?.itemId === item.id && paneTask.value.listId === item.list_id) return;
    paneTask.value = { listId: item.list_id, itemId: item.id, seq: ++seq };
  } else openSheet('list-task', { listId: item.list_id, itemId: item.id });
}

export const closePane = () => {
  paneTask.value = null;
};

/** The selected task moved to another list (maybe under a new id): keep the pane on it and the row highlighted. */
export function followTask(listId: string, itemId: string) {
  const cur = paneTask.value;
  if (cur) paneTask.value = { ...cur, listId, itemId };
}
