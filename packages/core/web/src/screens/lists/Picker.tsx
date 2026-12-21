// The list switcher on wide screens: a column in the sidebar, where a list can be dragged to a new place (mouse: drag; touch:
// press and hold) or moved with Alt+Up / Alt+Down. On phones the list's name opens the Lists sheet (ListsSheet.tsx), which
// reorders the same way.
import { useRef } from 'preact/hooks';
import type { TaskListInfo } from '@fd/shared';
import { Icon, personStyle } from '@fd/ui';
import { drag, gapAt, gapKey, gapTarget, pillGhost, startPress } from '../../lib/press-drag.ts';
import styles from './Lists.module.css';

export const colour = (color: string | null) => (color ? personStyle(color) : undefined);

/** Press-and-drag of one list among `rows`' children: the gap key while over the list, the drop as (from, to). Shared with the Lists sheet. */
export function pressList(e: PointerEvent, lists: TaskListInfo[], index: number, list: () => HTMLElement | null, onMove: (from: number, to: number) => void) {
  const l = lists[index]!;
  startPress(e, l.id, {
    resolve: (x, y) => gapKey(gapAt([...(list()?.children ?? [])] as HTMLElement[], x, y), index),
    ghost: () => pillGhost(l.title, l.emoji ?? undefined),
    onDrop: (key) => onMove(index, gapTarget(Number(key), index)),
  });
}

/**
 * Alt+Up / Alt+Down on a focused list link moves that list one place: the non-drag way to reorder. Focus returns to the
 * moved list's link once the rows have re-rendered.
 */
export function keyMoveList(e: KeyboardEvent, lists: TaskListInfo[], index: number, onMove: (from: number, to: number) => void) {
  const step = e.altKey && e.key === 'ArrowUp' ? -1 : e.altKey && e.key === 'ArrowDown' ? 1 : 0;
  if (!step) return;
  e.preventDefault();
  const to = index + step;
  if (to < 0 || to >= lists.length) return;
  const id = lists[index]!.id;
  const from = e.currentTarget as HTMLElement;
  const scope = from.closest('ul');
  onMove(index, to);
  // the move re-renders more than once (optimistic, then the refetch): put focus back on the link if it fell to the page
  for (const wait of [0, 60, 300, 800]) {
    setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      scope?.querySelector<HTMLElement>(`[data-list="${CSS.escape(id)}"]`)?.focus();
    }, wait);
  }
}

/** The insertion line for the row at `index`: before it, or after the last row. */
export function lineClass(over: string | null | undefined, index: number, count: number, before: string, after: string): string {
  if (over === undefined || over === null) return '';
  if (over === String(index)) return ` ${before}`;
  return index === count - 1 && over === String(count) ? ` ${after}` : '';
}

/** Wide: the lists as a column in the sidebar. */
export function Rail({ lists, starred, selected, onMove }: { lists: TaskListInfo[]; starred: number; selected: string; onMove: (from: number, to: number) => void }) {
  const ul = useRef<HTMLUListElement>(null);
  const d = drag.value;
  const over = d && lists.some((l) => l.id === d.id) ? d.over : null;
  return (
    <nav class={styles.side} aria-label="Lists">
      <a
        href="/lists/starred"
        class={`${styles.pick} ${styles.starPick}${selected === 'starred' ? ` ${styles.on}` : ''}`}
        aria-current={selected === 'starred' ? 'page' : undefined}
      >
        <span class={`${styles.railEmoji} ${styles.starIcon}`} aria-hidden="true">
          <Icon name="star" />
        </span>
        <span class={styles.name}>Starred</span>
        <span class={styles.n}>{starred}</span>
      </a>
      <div class={styles.sep} role="separator" />
      <ul class={`${styles.rail} ${styles.drags}`} ref={ul}>
        {lists.map((l, i) => {
          const on = l.id === selected;
          return (
            <li
              key={l.id}
              class={`${styles.row}${d?.id === l.id ? ` ${styles.lifted}` : ''}${lineClass(over, i, lists.length, styles.lineBefore!, styles.lineAfter!)}`}
              style={colour(l.color)}
              onPointerDown={(e) => pressList(e, lists, i, () => ul.current, onMove)}
            >
              <a
                href={`/lists/${encodeURIComponent(l.id)}`}
                class={`${styles.pick}${on ? ` ${styles.on}` : ''}`}
                aria-current={on ? 'page' : undefined}
                data-list={l.id}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onKeyDown={(e) => keyMoveList(e, lists, i, onMove)}
              >
                {l.emoji ? <span class={styles.railEmoji} aria-hidden="true">{l.emoji}</span> : null}
                <span class={styles.name}>{l.title}</span>
                <span class={styles.n}>{l.open_count}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
