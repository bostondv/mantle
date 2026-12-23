// "Shop for the week" (design/mocks/shop-week.html). Opened with { week } (the Monday). Toggling a dinner off re-runs
// the preview with that entry left out. Adds the ticked lines to the Groceries list.
import { useState } from 'preact/hooks';
import type { GroceryAddResponse, GroceryPreviewMeal, GroceryPreviewRequest } from '@fd/shared';
import { Button, EmptyState, Skeleton, Sheet, Toggle, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { today } from '../../../clock.ts';
import { mutate } from '../../../data.ts';
import type { SheetProps } from '../../../sheets.ts';
import { GroceryPreview } from '../../recipes/groceries/GroceryPreview.tsx';
import { usePreview, useTicks } from '../../recipes/groceries/preview.ts';
import styles from '../../recipes/groceries/groceries.module.css';
import { isDay, recipeArt, weekdayShort, weekStart } from '../weeks.ts';

const plural = (n: number) => (n === 1 ? '1 item' : `${n} items`);

export default function ShopWeekSheet({ close, ...props }: SheetProps) {
  const week = weekStart(isDay(props.week as string) ? (props.week as string) : today());
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const body: GroceryPreviewRequest = { week, excluded_entry_ids: excluded };
  const { data, pending, failed } = usePreview(body);
  const { on, toggle, setMany, picked } = useTicks(data?.lines);
  const off = new Set(excluded);
  const included = (data?.meals ?? []).filter((m) => !off.has(m.entry_id)).length;

  const flip = (id: string) => setExcluded((ex) => (ex.includes(id) ? ex.filter((x) => x !== id) : [...ex, id]));

  const add = async () => {
    if (!data || !picked.length || busy) return;
    setBusy(true);
    try {
      const r = await mutate<GroceryAddResponse>({
        request: () => api.post<GroceryAddResponse>('/api/groceries/add', { lines: picked.map((l) => ({ title: l.title, for: l.for, ...(l.on_list ? { keep: true } : {}) })) }),
        invalidate: ['/api/lists', `/api/lists/${encodeURIComponent(data.list_id)}`],
      });
      close();
      toast(`Added ${r.added} to Groceries${r.skipped > 0 ? `. ${r.skipped} already on the list.` : ''}`, { kind: 'success' });
    } catch {
      setBusy(false);
      toast("Couldn't add those to Groceries. Check the connection and try again.", { kind: 'error' });
    }
  };

  const meal = (m: GroceryPreviewMeal) => {
    const inc = !off.has(m.entry_id);
    const art = recipeArt(m.recipe_id, m.emoji);
    return (
      <div key={m.entry_id} class={`${styles.ml}${inc ? '' : ` ${styles.mlOff}`}`}>
        <span class={styles.art} style={{ background: art.background }}>
          {m.photo_url ? <img src={m.photo_url} alt="" loading="lazy" /> : art.emoji}
        </span>
        <span class={styles.mlTx}>
          <b>{m.title}</b>
          <small>
            {weekdayShort(m.date)} {m.meal}
            {m.servings ? ` · ${m.servings} servings` : ''}
          </small>
        </span>
        <Toggle checked={inc} label={`Shop for ${m.title}`} onChange={() => flip(m.entry_id)} />
      </div>
    );
  };

  return (
    <Sheet
      title="Shop for the week"
      size="lg"
      onClose={close}
    >
      <div class={styles.shop}>
        <section class={styles.meals} aria-label="Meals this week">
          <h3>Meals</h3>
          <p>Turn off anything you’re not cooking or already shopped for.</p>
          {data ? (
            data.meals.length ? (
              data.meals.map(meal)
            ) : (
              <p class={styles.empty}>No recipes planned this week.</p>
            )
          ) : failed ? null : (
            Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={52} radius={12} />)
          )}
        </section>

        <section class={styles.shopLines} aria-label="To buy">
          <h3>To buy</h3>
          {failed && !data ? (
            <EmptyState icon="wifi" title="Couldn’t work out the list">
              Check the connection and try again.
            </EmptyState>
          ) : !data ? (
            Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={22} radius={6} />)
          ) : data.lines.length === 0 ? (
            <p class={styles.empty}>{included === 0 ? 'Every meal is turned off, so there is nothing to buy.' : 'Nothing to add for these meals.'}</p>
          ) : (
            <GroceryPreview lines={data.lines} on={on} toggle={toggle} setMany={setMany} pending={pending} />
          )}
          <div class={styles.bar}>
            <small>
              Combined from {included} {included === 1 ? 'meal' : 'meals'}, scaled to each meal’s servings
            </small>
            <div class={styles.grow} />
            <Button variant="primary" size="lg" icon="shopping-cart" disabled={!data || !picked.length} loading={busy} onClick={() => void add()}>
              Add {plural(picked.length)} to Groceries
            </Button>
          </div>
        </section>
      </div>
    </Sheet>
  );
}
