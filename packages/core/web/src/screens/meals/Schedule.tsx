// The wide Meals list: one long scroll of days like a calendar schedule view. Starts at last week (faded), today is scrolled
// to the top, weeks are fetched one query each and more are added as you scroll near the end. Each day shows its dinner
// (or a dashed "Add…") and, only when planned, smaller breakfast, lunch and Other rows. Items select a meal via the URL.
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { MealEntry, MealsResponse, MealType, MoveMealRequest, MoveMealResponse } from '@fd/shared';
import { Icon, Skeleton, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, peek, useQuery } from '../../data.ts';
import { useAfterPaint } from '../../lib/afterPaint.ts';
import { openSheet } from '../../sheets.ts';
import { scrollPageTo } from '../../shell/header.ts';
import { drag, SLOT_ATTR, startPress } from './drag.ts';
import styles from './Meals.module.css';
import { addDays, dayLabel, dayNum, mealArt, mealHref, mealPhrase, MEAL_LABEL, MEALS, minutesText, moveEntries, weekDays, weekKey, weekRange, weekdayShort, weekStart } from './weeks.ts';

/** Bumped by the toolbar's Today button. */
export const jumpToToday = signal(0);

const HINT_ID = 'meal-drag-hint';
/** weeks after this one in the first load: last week, this week and two ahead = 4 weeks */
const AHEAD = 2;
/** weeks added each time the end of the list comes into view */
const MORE = 4;
/** weeks the list needs to scroll to today: last week, this week and the next, which fill a screen below today */
const FIRST_WEEKS = 3;
/** weeks drawn in the first commit; the rest of FIRST_WEEKS comes a frame later, held in the meantime by a blank of its height */
const FIRST_DRAWN = 2;
/** a week block: header + 7 empty days (.dy min-height) */
const WEEK_H = 40 + 7 * 67;
const MAX_WEEKS = 60;
/** Skeleton for the dish of a day: an item row (Meals.module.css .it). The day label is real, so the row is the height of an empty day. */
const DISH_H = 54;

const NO_MOTION = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface ScheduleProps {
  now: string;
  /** "date|meal|position" of the selected dish */
  sel: string | null;
  /** the day to scroll to at first: a week asked for in the URL, else today */
  anchor: string;
  /** a day the selection needs on screen even if it is far away */
  needDay: string | null;
  /** "date|meal" the add popover is open for */
  adding: string | null;
  onAdd: (date: string, meal: MealType, el: HTMLElement) => void;
  /** phones: the page scrolls (not this list), and the week headers stick below the top bar */
  doc?: boolean;
}

export function Schedule(props: ScheduleProps) {
  const { now, anchor, needDay } = props;
  const thisMonday = weekStart(now);
  const anchorWeek = weekStart(anchor);
  // the list starts a week before the anchor (last week, for today), unless a far-off week was asked for
  const base = addDays(anchorWeek === thisMonday || (anchorWeek > thisMonday && anchorWeek <= addDays(thisMonday, 7 * AHEAD)) ? thisMonday : anchorWeek, -7);
  const [ahead, setAhead] = useState(AHEAD);
  // the week of a day, counted from the first week of the list
  const weekIndex = (d: string) => Math.ceil((Date.parse(weekStart(d)) - Date.parse(base)) / (7 * 864e5));
  // a day the selection needs is drawn with a week below it; an asked-for week (?week=) only up to itself, as the scroll lands on it
  const needed = needDay ? weekIndex(needDay) + 2 : anchorWeek === thisMonday ? 0 : weekIndex(anchor) + 1;
  const count = Math.min(MAX_WEEKS, Math.max(ahead + 2, needed));
  const weeks = Array.from({ length: count }, (_, i) => addDays(base, i * 7));

  const doc = !!props.doc;
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  // today (or the asked-for week) goes to the top once the weeks above it are in: loading them later would push it down
  const first = useQuery<MealsResponse>(weekKey(base));
  const second = useQuery<MealsResponse>(weekKey(addDays(base, 7)));
  // the week the first scroll lands on: its rows exist only once its data is in, so the scroll waits for it too
  const landing = useQuery<MealsResponse>(weekKey(weekStart(needDay ?? anchor)));
  const settled = (q: typeof first) => q.data.value !== undefined || !!q.error.value;
  const ready = settled(first) && settled(second) && settled(landing);
  // the third week (drawn a slot after the first two) is fetched alongside them: asked for only when its block mounts, its skeleton
  // would sit on screen for a whole extra round trip
  useQuery<MealsResponse>(weekKey(addDays(base, 14)));
  const targetTop = (day: string) => {
    const sc = scroller.current;
    const row = sc?.querySelector<HTMLElement>(`[data-day="${day}"]`);
    if (!sc || !row) return null;
    const head = row.closest('section')?.querySelector<HTMLElement>('[data-wk]');
    const headH = head?.offsetHeight ?? 0;
    if (doc) {
      // the page scrolls: the day lands just under the top bar and the sticky week header
      const bar = document.querySelector('header');
      const stick = bar ? bar.getBoundingClientRect().height : parseFloat(getComputedStyle(sc).getPropertyValue('--stick')) || 0;
      return {
        sc,
        row,
        top: Math.max(0, window.scrollY + row.getBoundingClientRect().top - stick - headH),
        max: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
        cur: window.scrollY,
      };
    }
    return {
      sc,
      row,
      top: Math.max(0, sc.scrollTop + row.getBoundingClientRect().top - sc.getBoundingClientRect().top - headH),
      max: Math.max(0, sc.scrollHeight - sc.clientHeight),
      cur: sc.scrollTop,
    };
  };
  const scrollTo = (day: string, smooth: boolean) => {
    const pos = targetTop(day);
    if (!pos) return;
    if (doc) {
      scrollPageTo(pos.top, smooth);
      return;
    }
    pos.sc.scrollTo({ top: pos.top, behavior: smooth && !NO_MOTION() ? 'smooth' : 'auto' });
  };
  const did = useRef(false);
  const cancelPin = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!ready || did.current) return;
    did.current = true;
    // the selected day from the URL wins (back from the recipe picker), else today or the asked-for week. A frame later:
    // the shell turns on its fill layout (usePageHeader) after this first commit, and until then the list can't scroll.
    // Re-check briefly after layout settles (weeks above shifting, fonts, banner, or a late scroll reset) until the user interacts.
    const target = needDay ?? (anchorWeek === thisMonday ? now : anchorWeek);
    let stopped = false;
    let raf = 0;
    let follow = 0;
    let settleTimer = 0;
    let ro: ResizeObserver | null = null;
    const align = () => {
      if (stopped) return;
      const pos = targetTop(target);
      if (!pos) return;
      const clamped = Math.min(pos.top, pos.max);
      if (Math.abs(pos.cur - clamped) > 1) scrollTo(target, false);
    };
    const scheduleAlign = () => {
      if (stopped || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        align();
      });
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      cancelPin.current = null;
      if (raf) cancelAnimationFrame(raf);
      if (follow) cancelAnimationFrame(follow);
      if (settleTimer) clearTimeout(settleTimer);
      ro?.disconnect();
      for (const ev of ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const) {
        window.removeEventListener(ev, stop, true);
      }
    };
    cancelPin.current = stop;
    for (const ev of ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const) {
      window.addEventListener(ev, stop, { passive: true, capture: true });
    }
    raf = requestAnimationFrame(() => {
      raf = 0;
      scrollTo(target, false);
      setScrolled(true);
      follow = requestAnimationFrame(() => {
        follow = 0;
        align();
      });
    });
    if (typeof ResizeObserver !== 'undefined') {
      const sc = scroller.current;
      const section = sc?.querySelector<HTMLElement>(`[data-day="${target}"]`)?.closest('section');
      ro = new ResizeObserver(scheduleAlign);
      if (sc) ro.observe(sc);
      if (doc) {
        const bar = document.querySelector('header');
        if (bar) ro.observe(bar);
        ro.observe(document.body);
      }
      if (section) {
        for (let prev = section.previousElementSibling; prev; prev = prev.previousElementSibling) ro.observe(prev);
      }
    }
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(scheduleAlign);
    }
    settleTimer = window.setTimeout(stop, 1500);
    return stop;
  }, [ready]);

  // Weeks are drawn a few at a time: two first, the third (which fills the screen under today) a slot later while a blank holds its
  // place (one big render is a long task on a slow phone), then one more per idle slot until every week asked for is in. Weeks below the screen do not move what is on it.
  const [scrolled, setScrolled] = useState(false);
  const [drawn, setDrawn] = useState(() => Math.max(FIRST_DRAWN, needed));
  const shown = Math.min(count, Math.max(drawn, needed));
  useEffect(() => {
    if (!scrolled || shown >= count) return;
    const idle = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const id = idle ? idle(() => setDrawn(shown + 1), { timeout: 300 }) : window.setTimeout(() => setDrawn(shown + 1), 60);
    return () => ((window as { cancelIdleCallback?: (n: number) => void }).cancelIdleCallback && idle ? (window as unknown as { cancelIdleCallback: (n: number) => void }).cancelIdleCallback(id) : clearTimeout(id));
  }, [scrolled, shown, count]);
  // (a jump asked for before this list mounted is not replayed)
  const seen = useRef(jumpToToday.value);
  useEffect(() => {
    if (jumpToToday.value === seen.current) return;
    seen.current = jumpToToday.value;
    cancelPin.current?.();
    scrollTo(now, true);
  }, [jumpToToday.value]);

  // phones: the week headers stick right under the top bar, whatever height it has (safe area on an iPhone)
  useLayoutEffect(() => {
    const sc = scroller.current;
    const bar = document.querySelector('header');
    if (!doc || !sc || !bar) return;
    const set = () => sc.style.setProperty('--stick', `${bar.getBoundingClientRect().height}px`);
    set();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(set);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [doc]);

  useEffect(() => {
    const el = sentinel.current;
    const root = scroller.current;
    if (!el || !root || typeof IntersectionObserver === 'undefined') return;
    // More weeks only once the list has scrolled to today and every week asked for is drawn: before that the end of the
    // short list is on screen and would keep asking for more (the list grew to 8+ weeks on arrival).
    if (!scrolled || shown < count) return;
    const io = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && setAhead((n) => Math.min(MAX_WEEKS, n + MORE)), { root: doc ? null : root, rootMargin: '200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [count, scrolled, shown]);

  return (
    <div ref={scroller} class={`${styles.sched}${doc ? ` ${styles.schedDoc}` : ''}`} aria-label="Meal plan">
      {/* until the first two weeks are in, only they are drawn: the weeks below would be pushed down (and off screen) when today's week fills in and the list scrolls to it */}
      {weeks.slice(0, ready ? shown : 2).map((w, i) => (
        <WeekBlock key={w} monday={w} index={i} thisMonday={thisMonday} {...props} />
      ))}
      {ready && shown < Math.min(count, FIRST_WEEKS) ? <div aria-hidden="true" style={{ height: `${(Math.min(count, FIRST_WEEKS) - shown) * WEEK_H}px` }} /> : null}
      <div ref={sentinel} class={styles.end} aria-hidden="true" />
    </div>
  );
}

function WeekBlock({ monday, index, thisMonday, now, sel, adding, onAdd }: ScheduleProps & { monday: string; index: number; thisMonday: string }) {
  const key = weekKey(monday);
  const q = useQuery<MealsResponse>(key, { poll: index < 4 });
  // The dishes' emoji are drawn after the rows, two frames apart for each week: laying them out costs more than the rows themselves
  // (the wall frame's CPU), so one commit with everything was one long frame. The thumbnail's colour is there at once.
  const emoji = useAfterPaint(2 + 2 * index);
  const entries = q.data.value?.entries;
  const loading = entries === undefined && !q.error.value;
  const failed = entries === undefined && !!q.error.value;
  const days = weekDays(monday);
  const byCell = useMemo(() => {
    const m = new Map<string, MealEntry[]>();
    for (const e of entries ?? []) {
      const k = `${e.date}|${e.meal}`;
      m.set(k, [...(m.get(k) ?? []), e].sort((a, b) => a.position - b.position));
    }
    return m;
  }, [entries]);

  const label = monday === thisMonday ? 'This week' : monday === addDays(thisMonday, -7) ? 'Last week' : monday === addDays(thisMonday, 7) ? 'Next week' : null;
  const past = addDays(monday, 6) < now;

  // ---- drag and drop (drag.ts): lift a dish, drop it on an empty day's "Add…" or on a day's first dish to swap
  const dv = drag.value;
  const slotProps = (d: string, meal: MealType) => ({ [SLOT_ATTR]: `${d}|${meal}` });
  const slotCls = (d: string, meal: MealType) => (dv ? (dv.over === `${d}|${meal}` ? ` ${styles.over}` : ` ${styles.target}`) : '');
  const dragProps = (e: MealEntry) => ({
    onPointerDown: (ev: PointerEvent) => startPress(ev, e.id, (slot) => void moveDish(e, slot)),
    onDragStart: (ev: Event) => ev.preventDefault(),
  });
  const dragCls = (e: MealEntry) => (dv?.id === e.id ? ` ${styles.lifted}` : '');

  const dish = (e: MealEntry, big: boolean) => {
    const id = `${e.date}|${e.meal}|${e.position}`;
    const on = sel === id;
    const art = mealArt(e);
    const mins = minutesText(e.total_minutes);
    return (
      <div key={e.id} class={`${styles.drags}${slotCls(e.date, e.meal)}${dragCls(e)}`} {...(byCell.get(`${e.date}|${e.meal}`)?.[0] === e ? slotProps(e.date, e.meal) : {})} {...dragProps(e)}>
        <a class={`${styles.it}${big ? '' : ` ${styles.side}`}${on ? ` ${styles.sel}` : ''}`} href={mealHref(e.date, e.meal, e.position)} aria-current={on ? 'true' : undefined} aria-describedby={HINT_ID}>
          <span class={`${styles.thumb}${big ? '' : ` ${styles.thumbSm}`}`} style={{ background: art.background }}>
            {e.photo_url ? <img src={e.photo_url} alt="" loading="lazy" /> : emoji ? art.emoji : null}
          </span>
          <span class={styles.itx}>
            {big ? null : <small class={styles.k}>{MEAL_LABEL[e.meal]}</small>}
            <b>{e.title}</b>
            {big && mins ? <small class={styles.sm}>{mins}</small> : null}
          </span>
        </a>
      </div>
    );
  };

  const day = (d: string) => {
    const isToday = d === now;
    const dinners = byCell.get(`${d}|dinner`) ?? [];
    // breakfast, lunch and then Other, each row labelled, under the dinner
    const sides = MEALS.filter((m) => m !== 'dinner').flatMap((m) => byCell.get(`${d}|${m}`) ?? []);
    return (
      <div key={d} data-day={d} class={`${styles.dy}${isToday ? ` ${styles.today}` : ''}${d < now ? ` ${styles.past}` : ''}`} aria-current={isToday ? 'date' : undefined}>
        <div class={styles.dn}>
          <span>{weekdayShort(d)}</span>
          <b>{dayNum(d)}</b>
          {/* a day with no dinner has "Add…" (its menu switches meal); one with dinner needs this to take more */}
          {dinners.length && d >= now ? (
            <button type="button" class={`${styles.more}${adding === `${d}|dinner` ? ` ${styles.addOn}` : ''}`} aria-label={`Add more on ${dayLabel(d)}`} onClick={(ev) => onAdd(d, 'dinner', ev.currentTarget)}>
              ＋
            </button>
          ) : null}
        </div>
        <div class={styles.dishes}>
          {/* a second dinner is a small row like the other slots; a past day with nothing planned stays quiet */}
          {dinners.length ? (
            dinners.map((e, i) => dish(e, i === 0))
          ) : d < now ? (
            <span class={styles.none}>Nothing planned</span>
          ) : (
            <div class={slotCls(d, 'dinner').trim()} {...slotProps(d, 'dinner')}>
              <button type="button" class={`${styles.it} ${styles.add}${adding === `${d}|dinner` ? ` ${styles.addOn}` : ''}`} onClick={(ev) => onAdd(d, 'dinner', ev.currentTarget)}>
                <span class={`${styles.thumb} ${styles.thumbAdd}`}>＋</span>
                <span class={styles.itx}>
                  <b>Add…</b>
                </span>
              </button>
            </div>
          )}
          {sides.map((e) => dish(e, false))}
        </div>
      </div>
    );
  };

  // ---- moving a dish: one change on the server, undone by the mirror call
  const sendMove = (req: MoveMealRequest) => {
    const keys = [...new Set([weekKey(weekStart(req.from.date)), weekKey(weekStart(req.to.date))])];
    const all = keys.flatMap((k) => peek<MealsResponse>(k)?.entries ?? []);
    const moved = moveEntries(all, req.from, req.to, req.mode);
    return mutate<MoveMealResponse, MealsResponse>({
      optimistic: Object.fromEntries(
        keys.map((k) => [k, (cur: MealsResponse | undefined) => (cur ? { ...cur, entries: moved.filter((e) => e.date >= cur.from && e.date <= cur.to) } : (cur as never))]),
      ),
      request: () => api.post<MoveMealResponse>('/api/meals/move', req),
      invalidate: [...keys, '/api/today'],
    });
  };
  const moveDish = async (e: MealEntry, slot: string) => {
    const [date, meal] = slot.split('|') as [string, MealType];
    if (date === e.date && meal === e.meal) return;
    // the slot's first dish: not always position 0, since removing a dish leaves a gap
    const there = (peek<MealsResponse>(weekKey(weekStart(date)))?.entries ?? []).filter((x) => x.date === date && x.meal === meal).sort((a, b) => a.position - b.position)[0];
    const req: MoveMealRequest = { from: { date: e.date, meal: e.meal, position: e.position, id: e.id }, to: { date, meal, position: there?.position }, mode: there ? 'swap' : 'move' };
    try {
      const res = await sendMove(req);
      if (res.mode === 'noop') return;
      const back: MoveMealRequest = { from: { date, meal, position: res.entry.position, id: e.id }, to: { date: e.date, meal: e.meal, position: e.position }, mode: res.mode };
      const undo = async () => {
        try {
          await sendMove(back);
          toast(`Moved ${e.title} back`);
        } catch {
          toast("Couldn't undo that. Try again.", { kind: 'error' });
        }
      };
      const message = res.mode === 'swap' && res.other ? `Swapped ${e.title} with ${res.other.title}` : `Moved ${e.title} to ${weekdayShort(date)} ${mealPhrase(meal)}`;
      toast(message, { action: { label: 'Undo', onClick: () => void undo() } });
    } catch {
      toast("Couldn't move that. Try again.", { kind: 'error' });
    }
  };

  return (
    <section class={styles.week} data-week={monday} aria-busy={loading}>
      <div class={styles.wk} data-wk>
        <b>{label ?? weekRange(monday)}</b>
        {label ? <span>{weekRange(monday)}</span> : <span />}
        {past ? null : (
          <button type="button" class={styles.shop} aria-label="Shop for the week" onClick={() => openSheet('shop-week', { week: monday })}>
            <Icon name="shopping-cart" /> Shop
          </button>
        )}
      </div>
      {failed ? (
        <div class={styles.weekErr}>
          Couldn't load these days. <button type="button" onClick={() => void q.refresh()}>Try again</button>
        </div>
      ) : loading ? (
        days.map((d) => (
          <div key={`s${d}`} class={styles.dy}>
            <div class={styles.dn}>
              <span>{weekdayShort(d)}</span>
              <b>{dayNum(d)}</b>
            </div>
            <div class={styles.dishes}>
              <Skeleton height={DISH_H} radius={12} />
            </div>
          </div>
        ))
      ) : (
        days.map(day)
      )}
    </section>
  );
}
