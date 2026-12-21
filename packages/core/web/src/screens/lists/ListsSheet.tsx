// The Lists sheet (phone): every list with its emoji, open count and whether it syncs to the signed-in adult's Google Tasks.
// Tap a list to switch to it. Press and hold a list (mouse: drag) to move it, or Alt+Up / Alt+Down on a focused list.
// New list is the footer button; rename and archive are the pencil on the open list's page.
import { useRef } from 'preact/hooks';
import type { TaskListInfo } from '@fd/shared';
import { Button, Icon, Sheet } from '@fd/ui';
import { drag } from '../../lib/press-drag.ts';
import { keyMoveList, lineClass, pressList } from './Picker.tsx';
import styles from './ListsSheet.module.css';

export function ListsSheet({
  lists,
  selected,
  synced,
  onMove,
  onNew,
  close,
}: {
  lists: TaskListInfo[];
  selected: string;
  /** Ids of the lists the signed-in adult syncs to Google Tasks. */
  synced: Set<string>;
  onMove: (from: number, to: number) => void;
  onNew: () => void;
  close: () => void;
}) {
  const rail = useRef<HTMLUListElement>(null);
  const d = drag.value;
  const over = d && lists.some((l) => l.id === d.id) ? d.over : null;
  return (
    <Sheet title="Lists" onClose={close} footer={<Button variant="primary" icon="plus" onClick={onNew}>New list</Button>}>
      <p class={styles.hint}>Press and hold a list to move it</p>
      <ul class={`${styles.list} ${styles.drags}`} ref={rail}>
        {lists.map((l, i) => {
          const body = (
            <>
              {l.emoji ? <span class={styles.emoji} aria-hidden="true">{l.emoji}</span> : null}
              <span class={styles.text}>
                <span class={styles.name}>{l.title}</span>
                <span class={styles.meta}>
                  <span>{l.open_count} open</span>
                  {synced.has(l.id) ? (
                    <span class={styles.synced}>
                      <Icon name="link" />
                      Synced to your Tasks
                    </span>
                  ) : null}
                </span>
              </span>
            </>
          );
          return (
            <li
              key={l.id}
              class={`${styles.item}${d?.id === l.id ? ` ${styles.lifted}` : ''}${lineClass(over, i, lists.length, styles.lineBefore!, styles.lineAfter!)}`}
              onPointerDown={(e) => pressList(e, lists, i, () => rail.current, onMove)}
            >
              <a
                href={`/lists/${encodeURIComponent(l.id)}`}
                class={styles.pick}
                aria-current={l.id === selected ? 'page' : undefined}
                data-list={l.id}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onClick={close}
                onKeyDown={(e) => keyMoveList(e, lists, i, onMove)}
              >
                {body}
              </a>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
