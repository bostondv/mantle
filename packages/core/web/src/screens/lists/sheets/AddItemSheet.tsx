// "Add item" (the + button's List item tile on a phone). openSheet('add-list-item', { listId }): adds to that list. The field
// takes focus when it opens (the keyboard is ready) and stays open after each add, cleared, so several items go in a row;
// Done closes. Each add is optimistic (addItem.ts): an item the server never takes stays on the list as "Not saved".
import { useState } from 'preact/hooks';
import type { ListsResponse } from '@fd/shared';
import { Button, Icon, Sheet } from '@fd/ui';
import { useQuery } from '../../../data.ts';
import type { SheetProps } from '../../../sheets.ts';
import { addMany } from '../addAfter.ts';
import { addItem, LISTS } from '../addItem.ts';
import { pastedLines } from '../lines.ts';
import { unsaved } from '../unsaved.ts';
import styles from './AddItemSheet.module.css';

export default function AddItemSheet({ close, ...props }: SheetProps) {
  const listId = String(props.listId ?? 'groceries');
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const name = lists.data.value?.lists.find((l) => l.id === listId)?.title;
  const [draft, setDraft] = useState('');
  const [added, setAdded] = useState<string[]>([]);
  const notSaved = unsaved.value.filter((u) => u.list === listId).map((u) => u.title);

  const submit = (e: Event) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title) return;
    addItem(listId, title);
    setAdded((a) => [title, ...a]);
    setDraft('');
  };

  return (
    <Sheet title={name ? `Add to ${name}` : 'Add item'} onClose={close} footer={<Button variant="primary" onClick={close}>Done</Button>}>
      <form class={styles.form} onSubmit={submit}>
        <input
          class={styles.input}
          value={draft}
          placeholder="Add an item…"
          aria-label="Item"
          autoComplete="off"
          enterKeyHint="done"
          autofocus
          onInput={(e) => setDraft(e.currentTarget.value)}
          onPaste={(e) => {
            // several lines: one item each, in the order pasted (a block at the top of the list)
            const lines = pastedLines(e);
            if (!lines) return;
            e.preventDefault();
            addMany(listId, lines);
            setAdded((a) => [...lines, ...a]);
            setDraft('');
          }}
        />
        <Button type="submit" variant="primary" icon="plus" disabled={!draft.trim()} aria-label="Add">
          Add
        </Button>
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
