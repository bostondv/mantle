// "Add to Groceries" (design/mocks/add-groceries.html): one recipe's ingredients, scaled, as a grocery preview.
// Opened with { recipeId, servings? } from the recipe page. Adds the ticked lines to the Groceries list.
import { useState } from 'preact/hooks';
import type { GroceryAddResponse, GroceryPreviewRequest, Recipe } from '@fd/shared';
import { Button, EmptyState, Sheet, Skeleton, Stepper, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { mutate, useQuery } from '../../../data.ts';
import type { SheetProps } from '../../../sheets.ts';
import { GroceryPreview } from '../groceries/GroceryPreview.tsx';
import { usePreview, useTicks } from '../groceries/preview.ts';
import styles from '../groceries/groceries.module.css';

const plural = (n: number) => (n === 1 ? '1 item' : `${n} items`);

export default function AddGroceriesSheet({ close, ...props }: SheetProps) {
  const recipeId = props.recipeId as string;
  // Without a servings prop the recipe's own servings apply (the stepper still needs a number to show).
  const [servings, setServings] = useState<number | undefined>(typeof props.servings === 'number' ? props.servings : undefined);
  const [busy, setBusy] = useState(false);
  const base = useQuery<Recipe>(`/api/recipes/${encodeURIComponent(recipeId)}`, { poll: false });

  const body: GroceryPreviewRequest = servings === undefined ? { recipe_id: recipeId } : { recipe_id: recipeId, servings };
  const { data, pending, failed } = usePreview(body);
  const { on, toggle, setMany, picked } = useTicks(data?.lines);
  const shown = servings ?? base.data.value?.servings ?? 4;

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

  return (
    <Sheet
      title="Add to Groceries"
      onClose={close}
      footer={
        <div class={styles.foot}>
          <Button size="lg" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" size="lg" icon="shopping-cart" disabled={!data || !picked.length} loading={busy} onClick={() => void add()}>
            Add {plural(picked.length)}
          </Button>
        </div>
      }
    >
      <p class={styles.sub}>Untick what you already have.</p>
      <div class={styles.serv}>
        Servings <Stepper label="Servings" min={1} max={100} value={shown} onChange={setServings} />
      </div>

      {failed && !data ? (
        <EmptyState icon="wifi" title="Couldn’t work out the list">
          Check the connection and try again.
        </EmptyState>
      ) : !data ? (
        <div aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} height={22} radius={6} />
          ))}
        </div>
      ) : data.lines.length === 0 ? (
        <p class={styles.empty}>Nothing to add. This recipe has no ingredients.</p>
      ) : (
        <GroceryPreview lines={data.lines} on={on} toggle={toggle} setMany={setMany} pending={pending} />
      )}
    </Sheet>
  );
}
