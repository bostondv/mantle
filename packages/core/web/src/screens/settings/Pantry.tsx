// Pantry (adults): the staples the grocery sheets put in their own unticked group. One list for the household; every change
// is a PUT of the whole list (GET/PUT /api/pantry), optimistic, with the typed text kept when the save fails.
import { useState } from 'preact/hooks';
import type { PantryResponse, PutPantryRequest } from '@fd/shared';
import { Button, Card, EmptyState, Icon, Skeleton, TextField, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, useQuery } from '../../data.ts';
import styles from './Settings.module.css';

const PANTRY = '/api/pantry';
const clean = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const sorted = (items: string[]) => [...new Set(items)].sort((a, b) => a.localeCompare(b));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function Pantry() {
  const q = useQuery<PantryResponse>(PANTRY, { poll: false });
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const items = q.data.value?.items;

  const save = (next: string[], onFail?: () => void) =>
    mutate<PantryResponse, PantryResponse>({
      optimistic: { [PANTRY]: () => ({ items: next }) },
      request: () => api.put<PantryResponse>(PANTRY, { items: next } satisfies PutPantryRequest),
      onFail,
    });

  const add = () => {
    const name = clean(text);
    if (!name || !items) return;
    if (name.length > 80) {
      setError('Keep it under 80 characters.');
      return;
    }
    if (items.includes(name)) {
      setError(`${cap(name)} is already a staple.`);
      return;
    }
    setError('');
    const typed = text;
    setText('');
    save(sorted([...items, name]), () => setText(typed)).catch(() => toast(`Couldn’t add ${name}. Try again.`, { kind: 'error' }));
  };

  const remove = (name: string) => {
    if (!items) return;
    save(items.filter((i) => i !== name)).catch(() => toast(`Couldn’t remove ${name}. Try again.`, { kind: 'error' }));
  };

  return (
    <Card as="section" class={styles.card} id="pantry">
      <h2>Pantry {items ? <small>{items.length} staples</small> : null}</h2>
      <p>Staples sit in their own group at the bottom of the shopping sheets, unticked. Salt, pepper and water are never shown.</p>
      {items ? (
        items.map((name) => (
          <div class={styles.d} key={name}>
            <span class={styles.ic}>
              <Icon name="package" />
            </span>
            <div>
              <b>{cap(name)}</b>
            </div>
            <Button size="sm" aria-label={`Remove ${name}`} onClick={() => remove(name)}>
              Remove
            </Button>
          </div>
        ))
      ) : q.error.value ? (
        <EmptyState class={styles.err} icon="package" title="Couldn’t load the pantry" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <div class={styles.skel}>
          <Skeleton height={44} radius={12} />
          <Skeleton height={44} radius={12} />
          <Skeleton height={44} radius={12} />
        </div>
      )}
      <form
        class={styles.pantryAdd}
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <TextField
          label="Add a staple"
          value={text}
          maxLength={80}
          autoComplete="off"
          placeholder="e.g. sesame oil"
          hint="Type an item and press Enter."
          error={error}
          onValue={(v) => {
            setText(v);
            if (error) setError('');
          }}
          enterKeyHint="done"
        />
        <Button type="submit" variant="primary" icon="plus" disabled={!items || !clean(text)}>
          Add
        </Button>
      </form>
    </Card>
  );
}
