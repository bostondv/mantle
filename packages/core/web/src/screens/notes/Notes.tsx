// Notes (shared with the family): a grid of cards, pinned first, then the most recently edited. Tap a card to edit it;
// tick a checkbox on the card to change it in place.
import { useState } from 'preact/hooks';
import type { HouseholdResponse, Note, NoteResponse, NotesResponse } from '@fd/shared';
import { Button, EmptyState, Icon, Skeleton, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, useQuery } from '../../data.ts';
import { useLayout } from '../../layout.ts';
import { navigate } from '../../router.ts';
import { ago } from '../../shell/format.ts';
import { ShowMore } from '../../lib/ShowMore.tsx';
import { useIncremental } from '../../lib/useIncremental.ts';
import { usePageHeader } from '../../shell/header.ts';
import { toggleCheck } from './body.ts';
import { newNote } from './create.ts';
import { NoteText } from './NoteText.tsx';
import { noteBg } from './swatches.ts';
import styles from './Notes.module.css';

const NOTES = '/api/notes';

/** The card colour, also used by the fade at the foot of the text (a custom property, set inline). */
const cardVars = (bg: string) => ({ background: bg, '--card-bg': bg }) as unknown as Record<string, string>;

function Card({ note, byName }: { note: Note; byName: string | undefined }) {
  const toggle = (line: number) => {
    const body = toggleCheck(note.body, line);
    void mutate<NoteResponse, NotesResponse>({
      optimistic: { [NOTES]: (cur) => ({ notes: (cur?.notes ?? []).map((n) => (n.id === note.id ? { ...n, body } : n)) }) },
      request: () => api.patch<NoteResponse>(`/api/notes/${encodeURIComponent(note.id)}`, { body }),
    }).catch(() => toast("Couldn’t save that. Try again.", { kind: 'error' }));
  };
  const who = byName ? `${byName} · ${ago(note.updated_at)}` : ago(note.updated_at);
  return (
    <article class={styles.card} style={cardVars(noteBg(note.color))}>
      <a class={styles.stretch} href={`/notes/${encodeURIComponent(note.id)}`} aria-label={note.title || 'Untitled note'} />
      <div class={styles.inner}>
        {note.pinned ? <Icon name="pin" class={styles.pin} /> : null}
        {note.title ? <h2 class={styles.title}>{note.title}</h2> : null}
        <NoteText body={note.body} onToggle={toggle} />
        <small class={styles.meta}>{who}</small>
      </div>
    </article>
  );
}

export default function Notes() {
  const phone = useLayout() === 'phone';
  usePageHeader({ title: 'Notes' });
  const q = useQuery<NotesResponse>(NOTES);
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const [making, setMaking] = useState<'toolbar' | 'empty' | null>(null);
  const notes = q.data.value?.notes;
  const members = household.data.value?.members;
  // cards are tall: 24 fill a phone several times over; the rest are added as the end nears
  const inc = useIncremental(notes?.length ?? 0, { first: 24, step: 24, ready: !!notes });

  const create = (from: 'toolbar' | 'empty') => {
    if (making) return;
    setMaking(from);
    newNote().then(
      (id) => navigate(`/notes/${encodeURIComponent(id)}`),
      () => {
        setMaking(null);
        toast("Couldn’t start a note. Try again.", { kind: 'error' });
      },
    );
  };

  return (
    <div class={styles.wrap}>
      {phone ? null : (
        <div class={styles.toolbar}>
          <Button variant="primary" icon="plus" onClick={() => create('toolbar')} disabled={making !== null} loading={making === 'toolbar'}>
            New note
          </Button>
        </div>
      )}

      {notes ? (
        notes.length === 0 ? (
          <EmptyState icon="sticky-note" title="No notes yet" action={<Button variant="primary" icon="plus" onClick={() => create('empty')} disabled={making !== null} loading={making === 'empty'}>New note</Button>}>
            Jot down a reminder, a list or a plan. Everyone in the family sees it.
          </EmptyState>
        ) : (
          <div class={styles.grid}>
            {notes.slice(0, inc.count).map((n) => (
              <Card key={n.id} note={n} byName={members?.find((m) => m.id === n.updated_by)?.name} />
            ))}
            <ShowMore inc={inc} />
          </div>
        )
      ) : q.error.value ? (
        <EmptyState icon="wifi" title="Couldn’t load notes" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <div class={styles.grid} aria-busy="true">
          <Skeleton height={160} radius={18} />
          <Skeleton height={160} radius={18} />
          <Skeleton height={160} radius={18} />
        </div>
      )}
    </div>
  );
}
