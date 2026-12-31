// The recipe page's own view, shared by the recipe page (/recipes/:id) and the Meals detail: hero card (art, title, tags,
// times, Start cooking, Add to Groceries), ingredients with a servings stepper and tick-off, and steps. `useRecipeView` owns the data
// (servings, ticks, favourite); `RecipeBody` draws it. `column` stacks everything in one column for a narrow pane.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Recipe as RecipeT } from '@fd/shared';
import { ApiError, api } from '../../api.ts';
import { Button, Card, EmptyState, Icon, IconButton, Sheet, Skeleton, Stepper, toast } from '@fd/ui';
import { mutate, useQuery, type Query } from '../../data.ts';
import { useIsFrame } from '../../layout.ts';
import { openSheet } from '../../sheets.ts';
import { minutesText, monthDay, recipeArt } from '../meals/weeks.ts';
import { AddedBy } from './view/AddedBy.tsx';
import { HeadsUp } from './view/HeadsUp.tsx';
import { Ingredients } from './view/Ingredients.tsx';
import { analyseStep, StepText } from './view/steps.tsx';
import styles from './view/view.module.css';

export const recipePath = (id: string) => `/api/recipes/${encodeURIComponent(id)}`;

/** The host of the original page, for "Scan to view on …". */
function siteOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export interface RecipeView {
  id: string;
  base: string;
  q: Query<RecipeT>;
  /** the recipe, kept on screen while a new servings count is fetched */
  r: RecipeT | undefined;
  shown: number;
  setServ: (n: number) => void;
  ticks: Set<number>;
  tick: (i: number) => void;
  toggleFavourite: () => void;
}

/** Fetches the recipe at the chosen servings; call it keyed by id (a new recipe starts with fresh servings and ticks). */
export function useRecipeView(id: string): RecipeView {
  const base = recipePath(id);
  // `serv` is null until the recipe's own servings are known. Off the recipe's servings the page fetches ?servings=N.
  const [serv, setServ] = useState<number | null>(null);
  const keep = useRef<RecipeT | undefined>(undefined);
  const key = serv === null || serv === keep.current?.servings ? base : `${base}?servings=${serv}`;
  const q = useQuery<RecipeT>(key);
  // Keep the last answer on screen while a new servings count is fetched.
  if (q.data.value) keep.current = q.data.value;
  const r = q.data.value ?? keep.current;
  const [ticks, setTicks] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    if (serv === null && r) setServ(r.servings ?? 4);
  }, [r, serv]);

  const shown = serv ?? r?.servings ?? 4;
  const tick = (i: number) =>
    setTicks((cur) => {
      const next = new Set(cur);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const toggleFavourite = () => {
    if (!r) return;
    const next = !r.favourite;
    const keys = [...new Set([base, key])];
    void mutate<RecipeT, RecipeT>({
      optimistic: Object.fromEntries(keys.map((k) => [k, (cur: RecipeT | undefined) => (cur ? { ...cur, favourite: next } : cur) as RecipeT])),
      request: () => api.patch<RecipeT>(base, { favourite: next }),
      invalidate: keys,
    }).catch(() => toast("Couldn't update that recipe. Check the connection and try again.", { kind: 'error' }));
  };

  return { id, base, q, r, shown, setServ, ticks, tick, toggleFavourite };
}

/** The heart: toggles the recipe's favourite. */
export function FavouriteButton({ v }: { v: RecipeView }) {
  const on = v.r?.favourite ?? false;
  return (
    <IconButton
      icon="heart"
      aria-label={on ? 'Remove from favourites' : 'Add to favourites'}
      aria-pressed={on}
      class={on ? styles.favOn : undefined}
      onClick={v.toggleFavourite}
    />
  );
}

export function RecipeBody({
  v,
  column = false,
  heroActions,
  phoneRow,
  note,
}: {
  v: RecipeView;
  /** one column (photo, title block, ingredients, steps) instead of the page's three */
  column?: boolean;
  /** beside Start cooking, in the hero's action row */
  heroActions?: ComponentChildren;
  /** the recipe page's Edit / favourite / Delete row, shown on phones under Start cooking */
  phoneRow?: ComponentChildren;
  /** the planned meal's notes, high in the card: under the title and tags */
  note?: ComponentChildren;
}) {
  const frame = useIsFrame();
  const { r, id, shown, q } = v;
  const [qrOpen, setQrOpen] = useState(false);

  useEffect(() => setQrOpen(false), [id]);

  if (!r) {
    const missing = q.error.value instanceof ApiError && q.error.value.status === 404;
    if (missing) {
      return (
        <EmptyState icon="utensils" title="Recipe not found" action={<Button variant="primary" href="/recipes">Back to recipes</Button>}>
          It may have been deleted.
        </EmptyState>
      );
    }
    if (q.error.value) {
      return (
        <EmptyState icon="wifi" title="Couldn’t load this recipe" action={<Button variant="primary" onClick={() => void q.refresh()}>Try again</Button>}>
          Check the connection and try again.
        </EmptyState>
      );
    }
    return (
      <div class={styles.skel} aria-busy="true">
        <Skeleton height={200} radius={20} />
        <Skeleton height={20} width="60%" />
        <Skeleton height={20} width="40%" />
      </div>
    );
  }

  const art = recipeArt(r.id, r.emoji);
  const cooked = r.last_cooked ? `Last cooked ${monthDay(r.last_cooked)} · ${r.times_cooked}×` : 'Not cooked yet';
  const source = r.source_url;

  return (
    <div class={`${styles.rec}${column ? ` ${styles.one}` : ''}`}>
      <Card pad={false} class={styles.hero}>
        <div class={styles.art} style={{ background: art.background }}>
          {r.photo_url ? <img src={r.photo_url} alt="" /> : art.emoji}
          {source && frame ? (
            <IconButton
              icon="qr-code"
              aria-label="Show QR code for the original recipe"
              class={styles.qrBtn}
              onClick={() => setQrOpen(true)}
            />
          ) : null}
        </div>
        <div class={styles.bd}>
          <h2>{r.title}</h2>
          {r.tags.length ? (
            <div class={styles.tags}>
              {r.tags.map((t) => (
                <span key={t}>{t}</span>
              ))}
            </div>
          ) : null}
          {note}
          <div class={styles.meta}>
            <div>
              <small>Prep</small>
              <b>{minutesText(r.prep_minutes) || '—'}</b>
            </div>
            <div>
              <small>Cook</small>
              <b>{minutesText(r.cook_minutes) || '—'}</b>
            </div>
            <div>
              <small>Serves</small>
              <b>{shown}</b>
            </div>
          </div>
          {source && !frame && !column ? (
            <a class={`fd-btn fd-btn-secondary fd-btn-md ${styles.openOrig}`} href={source} target="_blank" rel="noopener noreferrer external">
              <Icon name="link" />
              Open original on {r.source_site ?? siteOf(source)}
            </a>
          ) : null}
          {/* the narrow Meals pane keeps the card to what the mock shows: the original is a small link, no "Added by" */}
          {source && !frame && column ? (
            <a class={styles.srcLink} href={source} target="_blank" rel="noopener noreferrer external">
              <Icon name="link" />
              {r.source_site ?? siteOf(source)}
            </a>
          ) : null}
          {column ? null : <AddedBy by={r.created_by} at={r.created_at} />}
          <div class={styles.actRow}>
            <a class={styles.cookbtn} href={`/recipes/${encodeURIComponent(id)}/cook?servings=${shown}`}>
              <Icon name="play" />
              Start cooking
            </a>
            {heroActions}
          </div>
          <Button block icon="shopping-cart" onClick={() => openSheet('add-groceries', { recipeId: id, servings: shown })}>
            Add to Groceries
          </Button>
          {phoneRow ? <div class={styles.phoneRow}>{phoneRow}</div> : null}
        </div>
      </Card>

      <div class={styles.ingCol}>
        <HeadsUp items={r.heads_up ?? []} />
        <Card pad={false} class={styles.ings}>
          <h3>
            Ingredients
            <Stepper label="Servings" min={1} max={100} value={shown} onChange={v.setServ} format={(n) => `${n} servings`} />
          </h3>
          <Ingredients items={r.ingredients} ticked={v.ticks} onTick={v.tick} />
        </Card>
      </div>

      <Card pad={false} class={styles.steps}>
        <h3>
          Steps <span class={styles.cooked}>{cooked}</span>
        </h3>
        {r.steps.map((s, i) => (
          <div key={s.position} class={styles.step}>
            <span class={styles.n}>{i + 1}</span>
            <StepText segs={analyseStep(s.text, r.ingredients)} />
          </div>
        ))}
        {r.notes ? <div class={styles.notes}>{r.notes}</div> : null}
      </Card>
      {qrOpen && source && frame ? (
        <Sheet
          title={r.title}
          onClose={() => setQrOpen(false)}
          footer={
            <Button size="lg" variant="ghost" onClick={() => setQrOpen(false)}>
              Close
            </Button>
          }
        >
          <div class={styles.qrSheet}>
            <img src={`/api/qr?recipe=${encodeURIComponent(id)}`} alt="QR code for the original recipe" width="320" height="320" />
            <p class={styles.qrTitle}>Open the original on your phone</p>
            <p class={styles.qrSite}>Scan to view on {r.source_site ?? siteOf(source)}</p>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}
