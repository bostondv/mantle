// Notes and substitutions on one planned dish ("potatoes and green beans"), on the meal page. Without a note only the button
// shows; with one, the note and an Edit button. The saved recipe is never touched.
import { useState } from 'preact/hooks';
import type { MealEntry } from '@fd/shared';
import { Button, TextArea, toast } from '@fd/ui';
import { saveNote } from './plan.ts';
import styles from './MealNote.module.css';

const MAX_NOTE = 500;

export function MealNote({ entry }: { entry: MealEntry }) {
  /** the text being typed; null while not editing */
  const [draft, setDraft] = useState<string | null>(null);
  const note = entry.note;

  const restore = () => void saveNote(entry, note).catch(() => toast("Couldn't put that note back. Try again.", { kind: 'error' }));
  const save = (next: string | null) => {
    setDraft(null);
    if (next === note) return;
    saveNote(entry, next).then(
      () => {
        if (!next) toast('Note removed', { action: { label: 'Undo', onClick: restore } });
      },
      () => {
        // open again with what was typed
        setDraft(next ?? note ?? '');
        toast("Couldn't save that note. Try again.", { kind: 'error' });
      },
    );
  };

  if (draft !== null) {
    return (
      <div class={styles.form}>
        <TextArea autofocus rows={3} aria-label="Notes and substitutions" placeholder="e.g. potatoes and green beans" maxLength={MAX_NOTE} value={draft} onValue={setDraft} />
        <div class={styles.row}>
          <Button variant="primary" disabled={!draft.trim() && !note} onClick={() => save(draft.trim() || null)}>
            Save note
          </Button>
          <Button variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          {note ? (
            <Button variant="ghost" icon="trash-2" class={styles.end} onClick={() => save(null)}>
              Remove note
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  if (!note) {
    return (
      <Button block icon="pencil" onClick={() => setDraft('')}>
        Add notes
      </Button>
    );
  }
  return (
    <section class={styles.note} aria-label="Meal notes">
      <div>
        <small>Notes</small>
        <p>{note}</p>
      </div>
      <Button size="sm" icon="pencil" aria-label="Edit note" onClick={() => setDraft(note)}>
        Edit
      </Button>
    </section>
  );
}
