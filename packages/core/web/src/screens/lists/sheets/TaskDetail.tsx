// A task's details (a to-do item), in two shapes with one set of behaviour: the `list-task` sheet (a full-height sheet on a phone,
// a centred modal on narrower wide screens) and the docked pane of the wide Lists screen (pane.ts). The title edits in place and
// the description saves when you leave it (blur, close, unmount), so closing never loses anything; the list chip moves the task,
// the due chip sets or clears the date. A top-level task also has its Subtasks block and a "Subtask of" picker (Subtasks.tsx);
// a subtask shows its parent as a chip at the top (tap to go there). Every write is optimistic.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ListResponse, ListsResponse } from '@fd/shared';
import { Button, Icon, IconButton, Sheet, TextArea, confirmSheet } from '@fd/ui';
import { useQuery } from '../../../data.ts';
import { EditableText } from '../EditableText.tsx';
import { LISTS, listPath } from '../addItem.ts';
import { moveToList, patchItem, removeItem } from '../itemOps.ts';
import { byOrder } from '../todo.ts';
import { DueChip, ListPicker } from './pickers.tsx';
import { SubtaskOf, SubtasksBlock } from './Subtasks.tsx';
import styles from './TaskSheet.module.css';
import subStyles from './Subtasks.module.css';

export function TaskDetail({
  variant,
  listId,
  itemId,
  close,
  onAt,
}: {
  variant: 'sheet' | 'pane';
  listId: string;
  itemId: string;
  close: () => void;
  /** The task is now at this list and id (after a move), so the host can keep pointing at it. */
  onAt?: (listId: string, itemId: string) => void;
}) {
  const pane = variant === 'pane';
  const [at, setAt] = useState({ listId, itemId });
  const detail = useQuery<ListResponse>(listPath(at.listId), { poll: false });
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const loaded = detail.data.value; // read once per render: the effect below must not mix it with a newer value of the signal
  const found = loaded?.items.find((i) => i.id === at.itemId);
  // keeps showing the task while it is mid-move (the list it left no longer has it, the other may not have answered yet)
  const last = useRef(found);
  if (found) last.current = found;
  const item = found ?? last.current;
  const siblings = loaded?.items ?? [];
  const todo = (lists.data.value?.lists ?? []).filter((l) => l.kind === 'todo');
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState<string | null>(null); // the description being typed, null = untouched
  const moving = useRef(false);

  const flush = useRef<() => void>(() => {});
  flush.current = () => {
    if (notes !== null && item && notes.trim() !== (item.notes ?? '')) void patchItem(item, { notes: notes.trim() || null });
  };
  // closing by Esc or the scrim unmounts the sheet before the textarea blurs: save what was typed then
  useEffect(() => () => flush.current(), []);

  // the task is gone (deleted elsewhere): nothing to show
  useEffect(() => {
    if (loaded && !found && !moving.current) close();
  }, [loaded, found]);

  // Esc closes the pane (the sheet has its own); not while a menu, dialog or an in-place edit is handling it. A layout effect:
  // a passive one can run a frame or more after the pane shows (Preact defers it to rAF), and an Esc pressed in that gap was lost.
  useLayoutEffect(() => {
    if (!pane) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pane]);

  if (!item) {
    return pane ? (
      <aside class={styles.pane} aria-label="Task" aria-busy="true" />
    ) : (
      <Sheet title="Task" onClose={close} size="md" phoneFull>
        <div class={styles.body} aria-busy="true" />
      </Sheet>
    );
  }

  const subs = siblings.filter((i) => i.parent_id === item.id).sort(byOrder);
  const parent = item.parent_id ? siblings.find((i) => i.id === item.parent_id) : undefined;
  /** shows another task of this list (the parent chip) in this same sheet or pane */
  const goTo = (id: string) => {
    flush.current();
    setNotes(null);
    setEditing(false);
    setAt({ listId: at.listId, itemId: id });
    onAt?.(at.listId, id);
  };

  const move = async (to: string) => {
    if (to === item.list_id) return;
    const prev = at;
    moving.current = true;
    setAt({ listId: to, itemId: item.id });
    onAt?.(to, item.id);
    const moved = await moveToList(item, to);
    if (!moved) {
      setAt(prev);
      onAt?.(prev.listId, prev.itemId);
    } else if (moved.id !== item.id) {
      last.current = moved;
      setAt({ listId: to, itemId: moved.id });
      onAt?.(to, moved.id);
    }
    // The cache swap under the new id renders once more with the old id, and that render's "task is gone" check runs after
    // this function returns: keep `moving` on until it has passed, or the sheet closes under the person after a move.
    setTimeout(() => {
      moving.current = false;
    }, 400);
  };

  const remove = async () => {
    const ok = await confirmSheet({ title: `Delete ${item.title}?`, body: 'This can’t be undone.', confirmLabel: 'Delete' });
    if (!ok) return;
    close();
    void removeItem(item);
  };

  const star = (
    <IconButton
      icon="star"
      size="sm"
      variant="ghost"
      class={`${styles.star}${item.starred ? ` ${styles.starOn}` : ''}`}
      aria-label={item.starred ? 'Unstar' : 'Star'}
      aria-pressed={!!item.starred}
      onClick={() => void patchItem(item, { starred: !item.starred })}
    />
  );
  const listPick = <ListPicker lists={todo} value={item.list_id} onPick={(id) => void move(id)} />;
  const fields = (
    <>
      {parent ? (
        <button type="button" class={`fd-chip fd-chip-md fd-chip-btn ${subStyles.parentChip}`} aria-label={`Subtask of ${parent.title}. Go to ${parent.title}`} onClick={() => goTo(parent.id)}>
          <Icon name="corner-left-up" />
          <span>{parent.title}</span>
        </button>
      ) : null}
      <EditableText
        class={styles.title}
        value={item.title}
        editing={editing}
        label="Task name"
        onEdit={() => setEditing(true)}
        onCommit={(text) => {
          setEditing(false);
          if (text && text !== item.title) void patchItem(item, { title: text });
        }}
      />
      <TextArea
        label="Description"
        placeholder="Add details"
        rows={4}
        value={notes ?? item.notes ?? ''}
        onValue={setNotes}
        onBlur={() => flush.current()}
      />
      <div class={styles.field}>
        <span class="fd-field-label">Due</span>
        <DueChip large value={item.due} onChange={(due) => void patchItem(item, { due })} />
      </div>
      {item.parent_id ? null : <SubtasksBlock parent={item} subs={subs} />}
      {subs.length ? null : <SubtaskOf item={item} tops={siblings.filter((i) => !i.parent_id)} />}
    </>
  );
  const deleteBtn = (
    <Button variant="ghost" icon="trash-2" class={styles.delete} onClick={() => void remove()}>
      Delete
    </Button>
  );
  const doneBtn = (
    <Button
      variant="primary"
      size={pane ? undefined : 'lg'}
      icon="check"
      onClick={() => {
        flush.current();
        close();
        void patchItem(item, { completed: !item.completed });
      }}
    >
      {item.completed ? 'Mark not done' : 'Mark done'}
    </Button>
  );

  if (pane) {
    return (
      <aside class={styles.pane} aria-label="Task">
        <div class={styles.paneHead}>
          <div class={styles.paneList}>{listPick}</div>
          <span class={styles.sp} />
          {star}
          <IconButton icon="x" size="sm" variant="ghost" aria-label="Close task" onClick={() => { flush.current(); close(); }} />
        </div>
        <div class={styles.body}>{fields}</div>
        <div class={styles.paneFoot}>
          {deleteBtn}
          {doneBtn}
        </div>
      </aside>
    );
  }

  return (
    <Sheet
      title="Task"
      class={styles.task}
      size="md"
      phoneFull
      onClose={close}
      footer={
        <>
          {deleteBtn}
          {doneBtn}
        </>
      }
    >
      <div class={styles.body}>
        {star}
        <div class={styles.listPick}>{listPick}</div>
        {fields}
      </div>
    </Sheet>
  );
}
