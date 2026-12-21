// Phone: the lists as a row of chips under the top bar (outside the list's card). Starred is first (hidden while nothing is
// starred, unless it is the open one), then every list with its open count, then a last icon chip for the Lists sheet
// (reorder, New list). The row scrolls sideways and keeps the open chip in view.
import { useEffect, useRef } from 'preact/hooks';
import type { TaskListInfo } from '@fd/shared';
import { Icon } from '@fd/ui';
import styles from './Lists.module.css';

export function ListChips({ lists, starred, selected, onAll }: { lists: TaskListInfo[]; starred: number; selected: string; onAll: () => void }) {
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    const r = row.current;
    const on = r?.querySelector<HTMLElement>('[aria-current]');
    if (!r || !on) return;
    // centre the open chip (scrollLeft only: scrollIntoView would also move the page)
    r.scrollLeft = on.offsetLeft - (r.clientWidth - on.offsetWidth) / 2;
  }, [selected, lists.length]);
  const chip = (on: boolean) => `fd-chip fd-chip-md fd-chip-btn ${styles.chip}${on ? ' on' : ''}`;
  return (
    <nav ref={row} class={styles.chips} aria-label="Lists">
      {starred > 0 || selected === 'starred' ? (
        <a href="/lists/starred" class={`${chip(selected === 'starred')} ${styles.starChip}`} aria-current={selected === 'starred' ? 'page' : undefined} aria-label={`Starred, ${starred}`}>
          <Icon name="star" />
          <span class={styles.n}>{starred}</span>
        </a>
      ) : null}
      {lists.map((l) => (
        <a key={l.id} href={`/lists/${encodeURIComponent(l.id)}`} class={chip(l.id === selected)} aria-current={l.id === selected ? 'page' : undefined} data-list={l.id}>
          {l.emoji ? <span class={styles.chipEmoji} aria-hidden="true">{l.emoji}</span> : null}
          {l.title}
          <span class={styles.n}>{l.open_count}</span>
        </a>
      ))}
      <button type="button" class={`${chip(false)} ${styles.moreChip}`} aria-haspopup="dialog" aria-label="All lists" onClick={onAll}>
        <Icon name="list-plus" />
      </button>
    </nav>
  );
}
