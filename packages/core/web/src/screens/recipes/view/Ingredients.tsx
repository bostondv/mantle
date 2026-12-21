import { Icon } from '@fd/ui';
import type { Ingredient } from '@fd/shared';
import styles from './view.module.css';

/** The ingredient list shared by the recipe sheet (tappable ticks) and cook mode (`mark` lights up this step's lines). */
export function Ingredients({
  items,
  ticked,
  onTick,
  mark,
  cls,
  rowCls,
}: {
  items: Ingredient[];
  ticked?: Set<number>;
  onTick?: (i: number) => void;
  /** indexes to highlight (cook mode); everything else is dimmed by `cls` */
  mark?: Set<number>;
  cls?: string;
  rowCls?: { on: string; qty: string };
}) {
  // contiguous runs of the same group, in recipe order; indexes stay the recipe's own (ticks, cook mode, scaling)
  const groups: { name: string | null; rows: { g: Ingredient; i: number }[] }[] = [];
  items.forEach((g, i) => {
    const last = groups[groups.length - 1];
    if (last && last.name === (g.grp ?? null)) last.rows.push({ g, i });
    else groups.push({ name: g.grp ?? null, rows: [{ g, i }] });
  });
  const grouped = groups.some((x) => x.name);

  const row = ({ g, i }: { g: Ingredient; i: number }) => {
    const label = g.item ?? g.raw;
    const body = (
      <>
        {onTick ? (
          <span class={styles.dot}>
            <Icon name="check" stroke-width="3" />
          </span>
        ) : null}
        <span class={rowCls?.qty ?? styles.qty}>{g.qty_text ?? ''}</span>
        <span>
          <span class={styles.name}>{label}</span>
          {g.note && !g.unparsed ? <small>{g.note}</small> : null}
        </span>
      </>
    );
    return onTick ? (
      <button key={g.id ?? i} type="button" role="checkbox" aria-checked={ticked?.has(i) ?? false} class={`${styles.row}${ticked?.has(i) ? ` ${styles.got}` : ''}`} onClick={() => onTick(i)}>
        {body}
      </button>
    ) : (
      <div key={g.id ?? i} class={`${rowCls ? '' : styles.row} ${mark?.has(i) ? rowCls?.on ?? '' : ''}`}>
        {body}
      </div>
    );
  };

  // no groups: one list, no headings. Groups: each is a card under its heading ("For the chicken", then its card).
  if (!grouped) return <div class={`${styles.list}${cls ? ` ${cls}` : ''}`}>{groups.flatMap((x) => x.rows).map(row)}</div>;
  return (
    <div class={`${styles.groups}${cls ? ` ${cls}` : ''}`}>
      {groups.map((x, n) => (
        <section key={n} class={styles.group} aria-label={x.name ?? 'Other ingredients'}>
          {x.name ? <h4 class={styles.head}>{x.name}</h4> : null}
          <div class={styles.gcard}>{x.rows.map(row)}</div>
        </section>
      ))}
    </div>
  );
}
