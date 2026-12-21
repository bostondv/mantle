// "New task" (the + button's Task tile on a to-do list, "Add a task" on a to-do list or Starred).
// openSheet('add-task', { listId?, starred? }): the list defaults to the open one (or the first to-do list); starred starts with the star on.
// The add is optimistic (addItem.ts): the task is at the top of its list at once, and one the server never takes stays as "Not saved".
// Enter in the title adds the task and keeps the sheet open with an empty title, for the next one (the list, date and star stay);
// "Add task" adds and closes, and once something was added with Enter, "Done" closes. Several pasted lines are one task each.
import { useState } from 'preact/hooks';
import type { ListsResponse } from '@fd/shared';
import { Button, Chip, Icon, Sheet, TextArea, TextField } from '@fd/ui';
import { useQuery } from '../../../data.ts';
import type { SheetProps } from '../../../sheets.ts';
import { addAfter } from '../addAfter.ts';
import { addItem, LISTS } from '../addItem.ts';
import { pastedLines } from '../lines.ts';
import { unsaved } from '../unsaved.ts';
import { DueChip, ListPicker } from './pickers.tsx';
import styles from './AddTaskSheet.module.css';

export default function AddTaskSheet({ close, ...props }: SheetProps) {
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const todo = (lists.data.value?.lists ?? []).filter((l) => l.kind === 'todo');
  const asked = typeof props.listId === 'string' ? props.listId : null;
  const [picked, setPicked] = useState<string | null>(null);
  const listId = picked ?? (asked && todo.some((l) => l.id === asked) ? asked : (todo[0]?.id ?? null));
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [due, setDue] = useState<string | null>(null);
  const [starred, setStarred] = useState(props.starred === true);
  const [added, setAdded] = useState<string[]>([]);
  const ready = !!title.trim() && !!listId;
  const notSaved = unsaved.value.filter((u) => u.list === listId).map((u) => u.title);
  const extras = () => ({ ...(due ? { due } : {}), ...(starred ? { starred: true } : {}) });

  /** Adds the typed task; `more` keeps the sheet open with an empty title (the description goes with the task). */
  const submit = (more: boolean) => {
    if (!ready || !listId) return;
    addItem(listId, title.trim(), { ...(notes.trim() ? { notes: notes.trim() } : {}), ...extras() });
    if (!more) return close();
    setAdded((a) => [title.trim(), ...a]);
    setTitle('');
    setNotes('');
  };
  /** Several lines pasted into the title: one task each, in the order pasted, at the top; the sheet stays open. */
  const pasteTasks = (lines: string[]) => {
    if (!listId) return;
    let after: string | undefined;
    for (const t of lines) after = addAfter(listId, t, after ? { after } : {}, extras()).id;
    setAdded((a) => [...lines, ...a]);
    setTitle('');
  };

  return (
    <Sheet
      title="New task"
      onClose={close}
      footer={
        ready || added.length === 0 ? (
          <Button variant="primary" size="lg" disabled={!ready} onClick={() => submit(false)}>
            Add task
          </Button>
        ) : (
          <Button variant="primary" size="lg" onClick={close}>
            Done
          </Button>
        )
      }
    >
      <form
        class={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit(true);
        }}
      >
        <TextField aria-label="Task" placeholder="What needs doing?" autoComplete="off" enterKeyHint="done" autoFocus
          value={title}
          onValue={setTitle}
          onPaste={(e: ClipboardEvent) => {
            const lines = pastedLines(e);
            if (!lines) return;
            e.preventDefault();
            pasteTasks(lines);
          }}
        />
        <TextArea aria-label="Description" placeholder="Description" rows={3} value={notes} onValue={setNotes} />
        <div class={styles.chips}>
          {listId ? <ListPicker lists={todo} value={listId} onPick={setPicked} title="Add to list" /> : null}
          <DueChip value={due} onChange={setDue} />
          <Chip icon="star" selected={starred} class={starred ? styles.starOn : ''} onClick={() => setStarred(!starred)}>
            Star
          </Chip>
        </div>
        <button type="submit" hidden />
      </form>
      {added.length > 0 ? (
        <ul class={styles.added} aria-label="Added">
          {added.map((t, i) => (
            <li key={`${added.length - i}-${t}`}>
              <Icon name={notSaved.includes(t) ? 'wifi-off' : 'check'} />
              <span>{t}</span>
              {notSaved.includes(t) ? <small>Not saved</small> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Sheet>
  );
}
