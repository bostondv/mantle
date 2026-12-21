// "Buy again" on a shopping list (wide screens): suggestion chips from GET /api/lists/:id/suggestions (what is due, often bought,
// recently bought, or needed by a planned meal). One tap adds the item through addItem (so it shows at once, saves with retries
// and is kept as "Not saved" if it can't be sent); the chip leaves at once and the suggestions are fetched again once the list
// has changed. When the endpoint fails or has nothing, the section is simply not there.
import { useEffect, useRef } from 'preact/hooks';
import type { Suggestion, SuggestionsResponse } from '@fd/shared';
import { Icon, SectionLabel, Skeleton } from '@fd/ui';
import { peek, refresh, setData, useQuery } from '../../data.ts';
import { addItem, listPath } from './addItem.ts';
import styles from './Lists.module.css';

export const suggestionsPath = (listId: string) => `${listPath(listId)}/suggestions`;

export function BuyAgain({ listId, listTitle, openTitles }: { listId: string; listTitle: string; openTitles: string }) {
  const key = suggestionsPath(listId);
  const q = useQuery<SuggestionsResponse>(key, { poll: false });
  const data = q.data.value;

  // the list changed (an item added or ticked, here or on another device): ask again, so the chips match what is on the list
  const first = useRef(openTitles);
  useEffect(() => {
    if (first.current === openTitles) return;
    first.current = openTitles;
    if (peek<SuggestionsResponse>(key)) void refresh(key);
  }, [openTitles]);

  if (!data) {
    if (q.error.value) return null;
    return (
      <section class={styles.buy} aria-busy="true">
        <SectionLabel>Buy again</SectionLabel>
        <div class={styles.chipsWrap}>
          {[88, 120, 100, 76, 108].map((w, i) => (
            <Skeleton key={i} width={w} height={44} radius={22} />
          ))}
        </div>
      </section>
    );
  }
  if (data.suggestions.length === 0) return null;

  const add = (s: Suggestion) => {
    const cur = peek<SuggestionsResponse>(key);
    if (cur) setData<SuggestionsResponse>(key, { ...cur, suggestions: cur.suggestions.filter((x) => x.title !== s.title) });
    void addItem(listId, s.title).then(() => refresh(key));
  };

  const chip = (s: Suggestion) => (
    <li key={s.title}>
      <button type="button" class={`fd-chip fd-chip-md fd-chip-btn ${styles.sug}`} aria-label={`Add ${s.title} (${s.detail})`} onClick={() => add(s)}>
        <Icon name="plus" />
        <span class={styles.sugText}>
          <span class={styles.sugTitle}>{s.title}</span>
          <small class={styles.sugWhy}>{s.detail}</small>
        </span>
      </button>
    </li>
  );
  // planned-meal ingredients get their own heading; the rest is what the family buys again
  const meals = data.suggestions.filter((s) => s.reason === 'meal');
  const again = data.suggestions.filter((s) => s.reason !== 'meal');

  return (
    <section class={styles.buy} aria-label={`Suggestions for ${listTitle}`}>
      {again.length > 0 ? (
        <>
          <SectionLabel>Buy again</SectionLabel>
          <ul class={styles.chipsWrap}>{again.map(chip)}</ul>
        </>
      ) : null}
      {meals.length > 0 ? (
        <>
          <SectionLabel>For this week’s meals</SectionLabel>
          <ul class={styles.chipsWrap}>{meals.map(chip)}</ul>
        </>
      ) : null}
    </section>
  );
}
