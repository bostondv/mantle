// The grocery preview list shared by "Add to Groceries" and "Shop for the week" (design/mocks/grocery-preview.css).
// Three groups: lines to buy (ticked), lines the grocery list already has (unticked; ticking one adds it again) and the
// pantry staples at the bottom (one row per item, unticked, with Select all / Clear all). Empty groups are not shown.
import type { GroceryLine } from '@fd/shared';
import { Icon } from '@fd/ui';
import styles from './groceries.module.css';

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function GroceryPreview({
  lines,
  on,
  toggle,
  setMany,
  pending,
}: {
  lines: GroceryLine[];
  on: (line: GroceryLine) => boolean;
  toggle: (line: GroceryLine) => void;
  /** tick or untick several lines at once (the pantry's Select all / Clear all) */
  setMany: (lines: GroceryLine[], value: boolean) => void;
  /** a refresh is in flight: keep the old lines on screen, dimmed */
  pending?: boolean;
}) {
  const toBuy = lines.filter((l) => !l.pantry && !l.on_list);
  const listed = lines.filter((l) => l.on_list && !l.pantry);
  const pantry = lines.filter((l) => l.pantry);
  const anyPantryOn = pantry.some(on);

  const row = (l: GroceryLine) => {
    const ticked = on(l);
    const listedAs = l.on_list && l.on_list_as && l.on_list_as.toLowerCase() !== l.item.toLowerCase() ? l.on_list_as : null;
    const small = [l.for.join(', '), listedAs ? `On list as “${listedAs}”` : ''].filter(Boolean).join(' · ');
    return (
      <button
        key={l.key}
        type="button"
        role="checkbox"
        aria-checked={ticked}
        class={`${styles.gp}${ticked ? ` ${styles.on}` : ''}`}
        onClick={() => toggle(l)}
      >
        <span class={styles.ck}>
          <Icon name="check" stroke-width="3" />
        </span>
        <span class={styles.tx}>
          {l.unparsed ? l.title : cap(l.item)}
          {small ? <small>{small}</small> : null}
        </span>
        {l.on_list ? <span class={`${styles.tag}${l.in_cart ? ` ${styles.cart}` : ''}`}>{l.in_cart ? 'In cart' : 'On list'}</span> : null}
        {!l.unparsed && l.qty_text ? <span class={styles.q}>{l.qty_text}</span> : null}
      </button>
    );
  };

  return (
    <div class={`${styles.lines}${pending ? ` ${styles.pending}` : ''}`} aria-busy={pending ? true : undefined}>
      {toBuy.map(row)}
      {listed.length ? (
        <>
          <div class={styles.sec}>Already on your list</div>
          {listed.map(row)}
        </>
      ) : null}
      {pantry.length ? (
        <>
          <div class={`${styles.sec} ${styles.secRow}`}>
            <span>Pantry · {pantry.length}</span>
            <button type="button" class={styles.lnk} onClick={() => setMany(pantry, !anyPantryOn)}>
              {anyPantryOn ? 'Clear all' : 'Select all'}
            </button>
          </div>
          {pantry.map(row)}
        </>
      ) : null}
    </div>
  );
}
