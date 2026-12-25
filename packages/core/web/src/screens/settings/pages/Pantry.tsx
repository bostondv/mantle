// Meals and groceries > Pantry staples: what the grocery sheets put in their own unticked group. One list for the household; one field finds
// a staple or adds it. Every change is a PUT of the whole list, shown at once, with what was typed kept when it fails.
import { useState } from 'preact/hooks';
import type { PantryResponse, PutPantryRequest } from '@fd/shared';
import { Icon, TextField, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { mutate, peek, useQuery } from '../../../data.ts';
import { PANTRY } from '../common.ts';
import { ActionRow, FailedRow, Group, LoadingRows, Nothing } from '../rows.tsx';
import styles from './Pantry.module.css';

const clean = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const sorted = (items: string[]) => [...new Set(items)].sort((a, b) => a.localeCompare(b));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function Pantry() {
  const q = useQuery<PantryResponse>(PANTRY, { poll: false });
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const items = q.data.value?.items;
  const name = clean(text);
  const found = items?.filter((i) => i.includes(name));

  const save = (next: string[], onFail?: () => void) =>
    mutate<PantryResponse, PantryResponse>({
      optimistic: { [PANTRY]: () => ({ items: next }) },
      request: () => api.put<PantryResponse>(PANTRY, { items: next } satisfies PutPantryRequest),
      onFail,
    });

  const add = () => {
    if (!name || !items) return;
    if (items.includes(name)) return setError(`${cap(name)} is already a staple.`);
    const typed = text;
    setText('');
    save(sorted([...items, name]), () => setText((now) => now || typed)).catch(() => toast(`Couldn’t add ${name}. Try again.`, { kind: 'error' }));
  };

  const remove = (item: string) => {
    const now = peek<PantryResponse>(PANTRY)?.items ?? [];
    save(now.filter((i) => i !== item)).then(
      () => toast(`Removed ${item}`, { action: { label: 'Undo', onClick: () => void save(sorted([...(peek<PantryResponse>(PANTRY)?.items ?? []), item])).catch(() => toast(`Couldn’t add ${item}. Try again.`, { kind: 'error' })) } }),
      () => toast(`Couldn’t remove ${item}. Try again.`, { kind: 'error' }),
    );
  };

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <TextField
          aria-label="Find or add a staple"
          placeholder="Find or add a staple"
          value={text}
          maxLength={80}
          autoComplete="off"
          enterKeyHint="done"
          error={error}
          onValue={(v) => {
            setText(v);
            setError('');
          }}
        />
      </form>
      <Group title={items ? `${items.length} ${items.length === 1 ? 'staple' : 'staples'}` : 'Staples'} note="Staples stay unticked in their own group when you shop. Salt, pepper and water are never shown.">
        {items && found ? (
          <>
            {name && !items.includes(name) ? <ActionRow icon="plus" label={`Add “${name}”`} onClick={add} /> : null}
            {found.length ? (
              <ul class={styles.chips} aria-label="Staples">
                {found.map((item) => (
                  <li key={item}>
                    {cap(item)}
                    <button type="button" aria-label={`Remove ${item}`} onClick={() => remove(item)}>
                      <Icon name="x" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : name ? null : (
              <Nothing>No staples yet.</Nothing>
            )}
          </>
        ) : q.error.value ? (
          <FailedRow what="the pantry" retry={() => void q.refresh()} />
        ) : (
          <LoadingRows n={6} />
        )}
      </Group>
    </>
  );
}
