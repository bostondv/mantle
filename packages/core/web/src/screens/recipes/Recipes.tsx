// Recipes library (design/mocks/recipes.html): search, favourites / quick / tag chips, sort, and a grid of cards.
// Phone: the search field is the control row; sort and filters are in a sheet behind the top bar's filter icon.
// Long libraries render only the rows near the viewport (see useRowWindow); the rest is padding.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { MealType, RecipeListItem, RecipeSort, RecipesResponse } from '@fd/shared';
import { Button, ButtonSpinner, Chip, EmptyState, Icon, SearchField, Select, Skeleton, toast } from '@fd/ui';
import { useLayout } from '../../layout.ts';
import { useQuery } from '../../data.ts';
import { useAfterPaint } from '../../lib/afterPaint.ts';
import { current, navigate } from '../../router.ts';
import { openSheet } from '../../sheets.ts';
import { FilterGroup, FilterSheet, ControlRow, SummaryChip } from '../../shell/ControlRow.tsx';
import { usePageHeader } from '../../shell/header.ts';
import { addDish, setReturnDay } from '../meals/plan.ts';
import { dayLabel, isDay, mealHref, MEAL_LABEL, minutesText, monthDay, recipeArt, weekdayLong } from '../meals/weeks.ts';
import styles from './Recipes.module.css';

const SORTS: { value: RecipeSort; label: string }[] = [
  { value: 'recent', label: 'Recently added' },
  { value: 'not-had-lately', label: 'Not had lately' },
  { value: 'alpha', label: 'A to Z' },
];
const OVERSCAN = 2;

/** Card size per layout: one row is `rowH` tall, rows are `gap` apart. Columns fit the width, at least 180 px each. */
const SIZE = { wide: { rowH: 230, gap: 14 }, phone: { rowH: 200, gap: 10 } } as const;
const MIN_CARD = 180;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return null;
}

/** Simple row windowing: which rows of the grid are on screen (plus OVERSCAN either side), from the scroll position. */
function useRowWindow(ref: { current: HTMLElement | null }, rows: number, step: number): [number, number] {
  const [range, setRange] = useState<[number, number]>([0, 8]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const scroller = scrollParent(el);
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = el.getBoundingClientRect().top - (scroller ? scroller.getBoundingClientRect().top : 0);
      const viewH = scroller ? scroller.clientHeight : window.innerHeight;
      const first = Math.max(0, Math.floor(-top / step) - OVERSCAN);
      const last = Math.min(rows, Math.ceil((viewH - top) / step) + OVERSCAN);
      setRange((prev) => (prev[0] === first && prev[1] === last ? prev : [first, Math.max(first, last)]));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    const target: EventTarget = scroller ?? window;
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [rows, step]);
  return range;
}

/** Select mode (/recipes?pick=DAY&meal=MEAL): the cards add the recipe to the plan instead of opening it. */
interface Pick {
  date: string;
  meal: MealType;
  busy: string | null;
  add: (r: RecipeListItem) => void;
}

function Card({ r, pick }: { r: RecipeListItem; pick: Pick | null }) {
  const meta = [minutesText(r.total_minutes), r.times_cooked ? `cooked ${r.times_cooked}×` : null, r.last_cooked ? `last ${monthDay(r.last_cooked)}` : null];
  const Tag = pick ? 'button' : 'a';
  const art = recipeArt(r.id, r.emoji);
  const emoji = useAfterPaint(); // the emoji a frame after the card: the first of each costs layout time
  const adding = pick?.busy === r.id;
  return (
    <Tag
      class={`${styles.card}${pick ? ` ${styles.pickCard}` : ''}`}
      {...(pick ? { type: 'button', disabled: pick.busy !== null, 'aria-busy': adding || undefined, onClick: () => pick.add(r) } : { href: `/recipes/${encodeURIComponent(r.id)}` })}
    >
      <span class={styles.art} style={{ background: art.background }}>
        {r.photo_url ? <img src={r.photo_url} alt="" loading="lazy" /> : emoji ? art.emoji : null}
        {r.favourite ? (
          <span class={styles.fav} aria-label="Favourite">
            <Icon name="heart" />
          </span>
        ) : null}
        {r.is_new ? <span class={styles.newTag}>New</span> : null}
        {pick ? (
          <span class={`${styles.pickPill}${adding ? ' fd-loading' : ''}`}>
            ＋ Add
            {adding ? <ButtonSpinner /> : null}
          </span>
        ) : null}
      </span>
      <span class={styles.tx}>
        <b>{r.title}</b>
        <small>{meta.filter(Boolean).join(' · ') || 'New'}</small>
      </span>
    </Tag>
  );
}

export default function Recipes() {
  const layout = useLayout();
  const size = SIZE[layout];
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [fav, setFav] = useState(false);
  const [quick, setQuick] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [sort, setSort] = useState<RecipeSort>('recent');

  const query = current.value.query;
  const pickDay = query.get('pick');
  const pickMeal = (['breakfast', 'lunch', 'dinner'] as const).find((m) => m === query.get('meal')) ?? 'dinner';
  const [busy, setBusy] = useState<string | null>(null);
  // wide: the day's selection beside the list; phone: the list (the detail of a day with nothing planned is empty)
  const back = isDay(pickDay) && layout !== 'phone' ? mealHref(pickDay, pickMeal) : '/meals';
  const pick: Pick | null = isDay(pickDay)
    ? {
        date: pickDay,
        meal: pickMeal,
        busy,
        add: (r) => {
          setBusy(r.id);
          addDish(pickDay, pickMeal, { recipe_id: r.id }).then(
            (saved) => {
              // phone: back to the plan, scrolled to that day; wide: the plan with the new dish selected beside it
              if (layout === 'phone') {
                setReturnDay(pickDay);
                navigate('/meals', { replace: true });
              } else navigate(mealHref(pickDay, pickMeal, saved.position), { replace: true });
              toast(`${r.title} added to ${dayLabel(pickDay)} ${MEAL_LABEL[pickMeal].toLowerCase()}`, { kind: 'success' });
            },
            () => {
              setBusy(null);
              toast("Couldn't add that to the plan. Try again.", { kind: 'error' });
            },
          );
        },
      }
    : null;

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const params = new URLSearchParams({ sort, limit: '500' });
  if (term) params.set('q', term);
  if (fav) params.set('favourite', '1');
  if (quick) params.set('quick', '1');
  if (tags.length) params.set('tags', tags.join(','));
  const q = useQuery<RecipesResponse>(`/api/recipes?${params}`, { poll: false });

  // Keep the last answer on screen while a new filter is fetched.
  const keep = useRef<RecipesResponse | undefined>(undefined);
  if (q.data.value) keep.current = q.data.value;
  const shown = q.data.value ?? keep.current;
  const list = shown?.recipes;
  const filtered = !!(term || fav || quick || tags.length);
  const clearFilters = () => {
    setFav(false);
    setQuick(false);
    setTags([]);
    setSort('recent');
  };
  const clear = () => {
    setSearch('');
    setTerm('');
    clearFilters();
  };
  const toggleTag = (t: string) => setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  // Phone: filters and sort sit behind the top bar's filter icon; what is on shows as one chip next to the search field.
  const phone = layout === 'phone';
  const [filtering, setFiltering] = useState(false);
  const active = [fav && 'Favourites', quick && 'Quick', ...tags, sort !== 'recent' && SORTS.find((x) => x.value === sort)?.label].filter((x): x is string => !!x);

  usePageHeader({
    title: 'Recipes',
    sub: shown ? `${shown.total} ${shown.total === 1 ? 'recipe' : 'recipes'}` : undefined,
    phoneActions: [{ icon: 'sliders-horizontal', label: 'Sort and filter', haspopup: 'dialog', badge: active.length > 0, onClick: () => setFiltering(true) }],
  });

  // Windowing: columns from the width, then the rows near the viewport.
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const hasRows = !!list?.length;
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [hasRows]);
  const cols = Math.max(2, Math.floor((width + size.gap) / (MIN_CARD + size.gap)));
  const rows = list ? Math.ceil(list.length / cols) : 0;
  const step = size.rowH + size.gap;
  const [a, b] = useRowWindow(wrap, rows, step);
  const from = Math.min(a, rows);
  const to = Math.min(Math.max(b, from), rows);

  return (
    <div class={styles.screen}>
      {pick ? (
        <div class={styles.banner}>
          <div>
            <b>
              Pick {MEAL_LABEL[pick.meal].toLowerCase()} for {weekdayLong(pick.date)}, {monthDay(pick.date)}
            </b>
            <small>Tap a recipe to add it to the plan</small>
          </div>
          <Button class={styles.cancel} onClick={() => navigate(back, { replace: true })}>
            Cancel
          </Button>
        </div>
      ) : null}
      {phone ? (
        <ControlRow>
          <SearchField class={styles.search} placeholder="Search recipes" aria-label="Search recipes" value={search} onValue={setSearch} />
          {active.length ? (
            <SummaryChip label={`Filtered by ${active.join(', ')}`} onClear={clearFilters}>
              {active.length === 1 ? active[0] : `${active.length} filters`}
            </SummaryChip>
          ) : null}
        </ControlRow>
      ) : (
        <>
          <div class={styles.toolbar}>
            <SearchField class={styles.search} placeholder="Search recipes" aria-label="Search recipes" value={search} onValue={setSearch} />
            <div class={styles.sort}>
              <Select aria-label="Sort recipes" options={SORTS} value={sort} onValue={(v) => setSort(v as RecipeSort)} />
            </div>
            {pick ? null : (
              <Button variant="primary" icon="plus" onClick={() => openSheet('add-recipe')}>
                Add recipe
              </Button>
            )}
          </div>

          <div class={styles.filters}>
            <Chip size="md" selected={!filtered} onClick={clear}>
              All
            </Chip>
            <Chip size="md" icon="heart" selected={fav} onClick={() => setFav(!fav)}>
              Favourites
            </Chip>
            <Chip size="md" icon="timer" selected={quick} onClick={() => setQuick(!quick)}>
              Quick
            </Chip>
            {shown?.tags.map((t) => (
              <Chip key={t} size="md" selected={tags.includes(t)} onClick={() => toggleTag(t)}>
                {t}
              </Chip>
            ))}
          </div>
        </>
      )}
      {phone && filtering ? (
        <FilterSheet title="Sort and filter" onClose={() => setFiltering(false)} onClear={clearFilters} canClear={active.length > 0}>
          <FilterGroup label="Sort by">
            {SORTS.map((o) => (
              <Chip key={o.value} size="md" selected={sort === o.value} onClick={() => setSort(o.value)}>
                {o.label}
              </Chip>
            ))}
          </FilterGroup>
          <FilterGroup label="Show only">
            <Chip size="md" icon="heart" selected={fav} onClick={() => setFav(!fav)}>
              Favourites
            </Chip>
            <Chip size="md" icon="timer" selected={quick} onClick={() => setQuick(!quick)}>
              Quick
            </Chip>
          </FilterGroup>
          {shown?.tags.length ? (
            <FilterGroup label="Tags">
              {shown.tags.map((t) => (
                <Chip key={t} size="md" selected={tags.includes(t)} onClick={() => toggleTag(t)}>
                  {t}
                </Chip>
              ))}
            </FilterGroup>
          ) : null}
        </FilterSheet>
      ) : null}

      {q.error.value && !shown ? (
        <EmptyState icon="wifi" title="Couldn’t load recipes" action={<Button variant="primary" onClick={() => void q.refresh()}>Try again</Button>}>
          Check the connection and try again.
        </EmptyState>
      ) : !list ? (
        <div ref={wrap} class={styles.grid} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: `${size.rowH}px`, gap: `${size.gap}px` }} aria-busy="true">
          {/* the same columns as the loaded grid, enough rows to fill the screen: the cards must not re-flow when the list arrives */}
          {Array.from({ length: cols * Math.max(2, Math.ceil(window.innerHeight / step)) }, (_, i) => (
            <Skeleton key={i} height={size.rowH} radius={20} />
          ))}
        </div>
      ) : list.length === 0 ? (
        filtered ? (
          <EmptyState icon="utensils" title="No recipes match" action={<Button onClick={clear}>Clear filters</Button>}>
            Try a shorter search, or turn off a filter.
          </EmptyState>
        ) : (
          <EmptyState icon="book-open" title="No recipes yet" action={<Button variant="primary" icon="plus" onClick={() => openSheet('add-recipe')}>Add recipe</Button>}>
            Paste a link or a caption, or type one in.
          </EmptyState>
        )
      ) : (
        <div ref={wrap} class={styles.windowed} style={{ paddingTop: `${from * step}px`, paddingBottom: `${(rows - to) * step}px` }} aria-busy={q.data.value === undefined ? true : undefined}>
          <div class={styles.grid} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: `${size.rowH}px`, gap: `${size.gap}px` }}>
            {list.slice(from * cols, to * cols).map((r) => (
              <Card key={r.id} r={r} pick={pick} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
