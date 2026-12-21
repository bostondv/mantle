// One row of a list (the panel, and Starred). Shopping rows: tick and title. To-do rows add a one-line description, a due
// chip, a star and a chevron that opens the task (the docked pane on wide Lists, else the task sheet: pane.ts). The title edits
// in place (EditableText.tsx) on both kinds until it is ticked: a ticked item is read-only (a shopping item is cleared from the
// done section, a task is deleted only from its sheet or pane).
// In a list's tree (`tree`): a subtask is indented under its parent with a guide line, a parent shows how many of its subtasks are
// done and a chevron that folds them, and a flattened subtask (By aisle) is flat with its parent's name under the title.
import { useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { ListKind, TaskItem } from '@fd/shared';
import { Check, Icon, IconButton, confirmSheet } from '@fd/ui';
import { EditableText } from './EditableText.tsx';
import { patchItem, removeItem, tickItem } from './itemOps.ts';
import { openTask, paneTask } from './pane.ts';
import { dueView } from './todo.ts';
import { isFlat, isKid, isParent } from './tree.ts';
import styles from './Lists.module.css';

/** Deleting a task that has subtasks asks first: they go with it. */
async function dropItem(item: TaskItem) {
  const n = item.subtask_total ?? 0;
  if (n > 0 && !(await confirmSheet({ title: `Delete ${item.title}?`, body: `Its ${n === 1 ? 'subtask goes' : `${n} subtasks go`} too. This can’t be undone.`, confirmLabel: 'Delete' }))) return;
  void removeItem(item);
}

const SAVE_FAILED = 'Couldn’t save that change. Check the connection and try again.';

export const isPending = (item: TaskItem) => item.id.startsWith('tmp-');

export function ItemRow({
  item,
  kind,
  today,
  class: cls = '',
  tree = false,
  folded = false,
  onFold,
  onNext,
  onBelow,
  onIndent,
  grip = false,
  ...rest
}: {
  item: TaskItem;
  kind: ListKind;
  today: string;
  class?: string;
  /** a row of a list's own tree (subtasks shown); Starred and the others show plain rows */
  tree?: boolean;
  /** this parent's subtasks are folded away */
  folded?: boolean;
  onFold?: () => void;
  /** Enter on a saved, non-empty title: open a blank row under this item. Returns true when it did (focus moves there). */
  onNext?: (item: TaskItem) => boolean;
  /** Several lines were pasted into the title: the first is this item's title (saved here), `rest` go in directly after it. */
  onBelow?: (item: TaskItem, rest: string[]) => void;
  /** Tab / Shift+Tab while the title is being edited (EditableText `onIndent`): returns whether the row moved. */
  onIndent?: (outdent: boolean, title: string) => boolean;
  /** a draggable row: its grip handle is the only place a drag starts (a 44 px hit area). A row of a tree that can't be dragged keeps the same space, empty. */
  grip?: boolean;
} & Omit<JSX.IntrinsicElements['li'], 'class'>) {
  const [editing, setEditing] = useState(false);
  const own = !isPending(item);
  // a ticked item is read-only: its title doesn't edit and it has no trash (its trailing width stays, so nothing shifts)
  const editable = own && !item.completed;
  const todo = kind === 'todo';
  // a ticked task shows its title only (the task sheet has the rest)
  const due = todo && item.due && !item.completed ? dueView(item.due, today) : null;
  const note = todo && item.notes && !item.completed ? item.notes : null;
  const hasMeta = !!(note || due);
  const kid = tree && isKid(item);
  const label = tree && isFlat(item) ? item.parent_title : null;
  const parent = tree && !kid && isParent(item);
  const total = item.subtask_total ?? 0;
  const done = item.subtask_done ?? 0;
  const hasSub = parent || !!label;
  // buttons in the trailing area: fold + star + chevron (a to-do), fold (a parent), and the trash while a shopping item is edited
  const slots = Math.max(1, (parent && onFold ? 1 : 0) + (todo ? 1 + (item.completed ? 0 : 1) : 0));
  const selected = todo && paneTask.value?.itemId === item.id; // open in the docked pane

  return (
    <li class={`${styles.item}${item.completed ? ` ${styles.done}` : ''}${hasMeta ? ` ${styles.hasMeta}` : ''}${hasSub ? ` ${styles.hasSub}` : ''}${kid ? ` ${styles.kid}` : ''}${selected ? ` ${styles.selected}` : ''}${cls ? ` ${cls}` : ''}`} aria-current={selected ? 'true' : undefined} {...rest}>
      {tree ? (
        <span class={`${styles.grip}${grip ? '' : ` ${styles.gripOff}`}`} {...(grip ? { 'data-grip': '' } : {})} aria-hidden="true">
          {grip ? <Icon name="grip-vertical" /> : null}
        </span>
      ) : null}
      <Check checked={item.completed} label={item.title} disabled={!own} onChange={(completed) => void tickItem(item, completed, 'Couldn’t update that item. Check the connection and try again.')} />
      <div class={styles.mid}>
        <EditableText
          class={styles.title}
          value={item.title}
          editing={editing}
          disabled={!editable}
          label="Item name"
          keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          onEdit={() => setEditing(true)}
          onIndent={onIndent}
          onCommit={(text, enter) => {
            setEditing(false);
            if (text !== null && text !== item.title) {
              if (text === '') {
                // a to-do keeps its title (an emptied one reverts, the text is already back); a shopping item is deleted
                if (!todo) void removeItem(item);
              } else void patchItem(item, { title: text }, SAVE_FAILED);
            }
            return !!(enter && text && onNext?.(item));
          }}
          onLines={
            onBelow
              ? ([first, ...more]) => {
                  setEditing(false);
                  if (first !== item.title) void patchItem(item, { title: first! }, SAVE_FAILED);
                  onBelow(item, more);
                }
              : undefined
          }
        />
        {parent ? (
          <div class={styles.prog}>
            <span class={styles.bar} aria-hidden="true">
              <i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
            </span>
            {done} of {total}
          </div>
        ) : label ? (
          <div class={styles.prog}>{label}</div>
        ) : null}
        {hasMeta ? (
          // the description and the date open the task: one button (a 44 px target), so neither thin line crowds the title above it
          <button type="button" class={styles.metaBtn} data-nodrag="" onClick={() => openTask(item)}>
            {note ? <span class={styles.note}>{note}</span> : null}
            {due ? (
              <span class={styles.meta}>
                <span class={`${styles.due}${due.tone ? ` ${styles[due.tone]}` : ''}`}>
                  <Icon name="calendar" />
                  {due.label}
                </span>
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      {own ? (
        // The trailing buttons keep the same width whether or not the title is being edited (`--slots` buttons wide), so the
        // title keeps its width and wraps the same: editing swaps star + chevron for nothing (a to-do) or the trash (shopping).
        <div class={styles.act} style={{ '--slots': slots }}>
          {editing ? (
            todo ? null : (
              <IconButton
                icon="trash-2"
                size="sm"
                variant="ghost"
                class={styles.trash}
                aria-label={`Delete ${item.title}`}
                data-nodrag=""
                // keeps focus in the title, so the blur doesn't save a change to an item that is being deleted
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setEditing(false);
                  void dropItem(item);
                }}
              />
            )
          ) : (
            <>
              {parent && onFold ? (
                <IconButton
                  icon={folded ? 'chevron-right' : 'chevron-down'}
                  size="sm"
                  variant="ghost"
                  class={styles.fold}
                  aria-label={`${folded ? 'Show' : 'Hide'} the subtasks of ${item.title}`}
                  aria-expanded={!folded}
                  data-nodrag=""
                  onClick={onFold}
                />
              ) : null}
              {!todo || item.completed ? null : (
                <IconButton
                  icon="star"
                  size="sm"
                  variant="ghost"
                  class={`${styles.star}${item.starred ? ` ${styles.starOn}` : ''}`}
                  aria-label={item.starred ? `Unstar ${item.title}` : `Star ${item.title}`}
                  aria-pressed={!!item.starred}
                  data-nodrag=""
                  onClick={() => void patchItem(item, { starred: !item.starred })}
                />
              )}
              {todo ? <IconButton icon="chevron-right" size="sm" variant="ghost" class={styles.chev} aria-label={`Open ${item.title}`} data-nodrag="" onClick={() => openTask(item)} /> : null}
            </>
          )}
        </div>
      ) : null}
    </li>
  );
}
