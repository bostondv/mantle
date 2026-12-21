// The blank row under an item after Enter (draft.ts). It edits at once. Enter with text adds the item right after the row above
// and opens the next blank row under it (so a list can be typed in a run); Enter on nothing, leaving it empty, or Escape drops it.
// The row above may still be being created: addAfter waits for its real id before it asks for the position.
import { useEffect, useRef } from 'preact/hooks';
import { Check } from '@fd/ui';
import { EditableText } from './EditableText.tsx';
import { addAfter, addMany, realIdOf } from './addAfter.ts';
import { closeDraft, nextDraft, typed, type Draft } from './draft.ts';
import styles from './Lists.module.css';

export function DraftRow({ d, todo }: { d: Draft; todo: boolean }) {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false; // a row that is taken out while focused blurs: that must not add anything
    };
  }, []);
  const where = () => ({ after: realIdOf(d.after), ...(d.parent ? { parent_id: d.parent } : {}) });

  return (
    <li class={`${styles.item}${d.parent ? ` ${styles.kid}` : ''}`} data-draft="">
      <span class={`${styles.grip} ${styles.gripOff}`} aria-hidden="true" />
      <Check checked={false} label="New item" disabled onChange={() => undefined} />
      <div class={styles.mid}>
        <EditableText
          class={styles.title}
          value={typed.text}
          editing
          autoEdit
          label="New item"
          onEdit={() => undefined}
          onType={(t) => (typed.text = t)}
          onCommit={(text, enter) => {
            if (!alive.current) return false;
            if (!text) {
              closeDraft();
              return false;
            }
            const added = addAfter(d.list, text, where());
            if (enter) {
              nextDraft(d, added.id);
              return true;
            }
            closeDraft();
            return false;
          }}
          onLines={(lines) => {
            // the first line is this row's item, the rest follow it
            const [first, ...rest] = lines;
            const added = addAfter(d.list, first!, where());
            addMany(d.list, rest, { after: added.id, ...(d.parent ? { parent_id: d.parent } : {}) });
            closeDraft();
          }}
        />
      </div>
      <div class={styles.act} style={{ '--slots': todo ? 2 : 1 }} />
    </li>
  );
}
