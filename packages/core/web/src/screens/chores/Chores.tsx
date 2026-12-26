// Chores board (design/mocks/chores.html). A column per person on wide screens; on phones one person per screen
// (swipe, or the tabs). Routines are grouped by part of day, chores follow with an optional time and "N days late".
import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChoreOccurrence, ChoreProgress, ChoresResponse, Daypart, HouseholdResponse, Member } from '@fd/shared';
import { Avatar, Button, Check, Chip, EmptyState, Icon, IconButton, Skeleton, personStyle, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { now, tick, today } from '../../clock.ts';
import { mutate, useQuery } from '../../data.ts';
import { session, useLayout } from '../../layout.ts';
import { triggerHaptic } from '../../native.ts';
import { current, navigate } from '../../router.ts';
import { ControlEnd, ControlRow, MenuChip, TextChip, type MenuOption } from '../../shell/ControlRow.tsx';
import { usePageHeader } from '../../shell/header.ts';
import { openSheet } from '../../sheets.ts';
import { dayFrom, longDay, shiftDay, time12 } from './dates.ts';
import { codeOf, deleteJson } from './request.ts';
import styles from './Chores.module.css';

const DAYPARTS: Daypart[] = ['morning', 'afternoon', 'evening'];
const PART: Record<Daypart, { icon: string; label: string }> = {
  morning: { icon: '☀️', label: 'Morning' },
  afternoon: { icon: '🌤️', label: 'Afternoon' },
  evening: { icon: '🌙', label: 'Evening' },
};
const FIRST_COLUMNS = 2;
const HOUSE_COLOR = '#6E52D9';

interface Column {
  id: string;
  name: string;
  color: string;
  /** the household member; undefined for the Household column (anyone can do those) */
  member?: Member;
}

const occKey = (o: ChoreOccurrence) => `${o.chore_id}:${o.date}`;

/** Whether a part of the day starts expanded: the current part, unfinished earlier parts, and every part on other days. */
function startsOpen(day: string, part: Daypart, complete: boolean, nowPart: Daypart): boolean {
  const t = today();
  if (day !== t) return day > t || !complete;
  if (part === nowPart) return true;
  return DAYPARTS.indexOf(part) < DAYPARTS.indexOf(nowPart) && !complete;
}

/** The board as it will look once the server confirms the tick, so the check moves at once. */
function applyTick(b: ChoresResponse, o: ChoreOccurrence, checked: boolean, who: string | null, earns: boolean): ChoresResponse {
  const d = checked ? 1 : -1;
  const sameCopy = (x: ChoreOccurrence) =>
    x.chore_id === o.chore_id && x.date === o.date && x.up_for_grabs === o.up_for_grabs && (o.up_for_grabs || x.profile_id === o.profile_id);
  const occurrences = b.occurrences.map((x) =>
    sameCopy(x)
      ? {
          ...x,
          done: checked,
          profile_id: o.up_for_grabs ? (checked ? who : null) : x.profile_id,
          completed_by: checked ? who : null,
          completed_at: checked ? now() : null,
        }
      : x,
  );
  const progress: Record<string, ChoreProgress> = { ...b.progress };
  let household = b.household;
  if (o.up_for_grabs) {
    household = { ...household, done: household.done + d };
  } else if (o.profile_id && progress[o.profile_id]) {
    const p = progress[o.profile_id]!;
    const pc = o.type === 'routine' && o.daypart ? p.parts[o.daypart] : undefined;
    progress[o.profile_id] = {
      ...p,
      done: p.done + d,
      parts: o.daypart && pc ? { ...p.parts, [o.daypart]: { ...pc, done: pc.done + d } } : p.parts,
    };
  }
  const stars = earns ? o.stars * d : 0;
  if (who && progress[who]) progress[who] = { ...progress[who]!, stars_today: progress[who]!.stars_today + stars };
  const balances = who && earns ? { ...b.balances, [who]: (b.balances[who] ?? 0) + stars } : b.balances;
  return { ...b, occurrences, progress, household, balances };
}

export default function Chores() {
  const phone = useLayout() === 'phone';
  usePageHeader({ title: 'Chores', fill: true, phoneActions: [{ icon: 'star', label: 'Rewards', href: '/rewards' }] });
  void tick.value;
  const date = dayFrom(current.value.query.get('date'));
  const isToday = date === today();
  const isFuture = date > today();
  const boardKey = `/api/chores?date=${date}`;
  const board = useQuery<ChoresResponse>(boardKey);
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const boardEl = useRef<HTMLDivElement>(null);

  const b = board.data.value;
  const members = household.data.value?.members ?? [];
  // Wide screens: the board lands in a few commits (the first columns, then two more a frame at a time) so no single task lays out
  // every column's text for the first time (one long frame on the wall frame). The rest keep their skeleton meanwhile.
  const ready = !!b && !!household.data.value;
  const total = members.length + 1;
  const [limit, setLimit] = useState(FIRST_COLUMNS);
  useEffect(() => {
    if (!ready) return setLimit(FIRST_COLUMNS);
    if (limit >= total) return;
    // effects run at the start of a frame, before its layout: a timeout lets the columns so far paint on their own
    const t = setTimeout(() => setLimit(limit + 2), 0);
    return () => clearTimeout(t);
  }, [ready, limit, total]);
  const starIds = new Set(members.filter((m) => m.stars).map((m) => m.id));
  const nameOf = (id: string | null) => members.find((m) => m.id === id)?.name ?? '';
  const cols: Column[] = [
    ...members.map((m) => ({ id: m.id, name: m.name, color: m.color, member: m })),
    { id: 'household', name: 'Household', color: HOUSE_COLOR },
  ];

  /** Ticks or unticks one occurrence. `doer` is who ticked an up-for-grabs chore (null on untick). */
  async function setDone(o: ChoreOccurrence, checked: boolean, doer: string | null) {
    if (!b) return;
    // The person the copy is for: its assignee, or for Household whoever ticked it (the one it was ticked for on untick).
    const who = o.up_for_grabs ? (checked ? doer : o.profile_id) : o.profile_id;
    const earns = !!who && starIds.has(who) && o.stars > 0;
    const path = `/api/chores/${o.chore_id}/complete`;
    const body = { date: o.date, profile_id: who };
    triggerHaptic(checked ? 'success' : 'light');
    try {
      await mutate<unknown, ChoresResponse>({
        optimistic: { [boardKey]: (cur) => applyTick(cur ?? b, o, checked, who, earns) },
        request: () => (checked ? api.post(path, body) : deleteJson(path, body)),
        invalidate: [boardKey, '/api/rewards'],
      });
    } catch (err) {
      toast(codeOf(err) === 'already_done' ? 'Someone ticked that one first.' : "Couldn't save that tick. Try again.", { kind: 'error' });
    }
  }

  function onTick(o: ChoreOccurrence, checked: boolean) {
    if (!checked) {
      void setDone(o, false, null);
      return;
    }
    const me = session.value?.member_id ?? null;
    // A household chore on a frame (nobody signed in) asks who did it.
    if (o.up_for_grabs && !me) setPick(occKey(o));
    else void setDone(o, true, me);
  }

  const go = (day: string | null) => navigate(day ? `/chores?date=${day}` : '/chores');
  const showCol = (i: number) => {
    const el = boardEl.current;
    const col = el?.children[i] as HTMLElement | undefined;
    if (!el || !col) return;
    el.scrollTo({ left: col.offsetLeft - (el.clientWidth - col.offsetWidth) / 2, behavior: 'smooth' });
    setActive(i);
  };
  /** Phones: the column nearest the middle of the board is the one shown in the tabs. */
  const onBoardScroll = () => {
    const el = boardEl.current;
    if (!el) return;
    const mid = el.scrollLeft + el.clientWidth / 2;
    let best = 0;
    let dist = Infinity;
    Array.from(el.children).forEach((c, i) => {
      const d = Math.abs((c as HTMLElement).offsetLeft + c.clientWidth / 2 - mid);
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    setActive(best);
  };

  // Phone: a day menu (yesterday, today, tomorrow, or the day on screen) with prev/next; Rewards is in the top bar and Add in the + menu.
  const nowDay = today();
  const dayLabel = (d: string) => (d === nowDay ? 'Today' : d === shiftDay(nowDay, -1) ? 'Yesterday' : d === shiftDay(nowDay, 1) ? 'Tomorrow' : longDay(d));
  const dayOptions: MenuOption<string>[] = [shiftDay(nowDay, -1), nowDay, shiftDay(nowDay, 1)]
    .concat([-1, 0, 1].includes(Math.round((Date.parse(date) - Date.parse(nowDay)) / 86_400_000)) ? [] : [date])
    .sort()
    .map((d) => ({ value: d, label: dayLabel(d), hint: dayLabel(d) === longDay(d) ? undefined : longDay(d) }));
  const toolbar = phone ? (
    <ControlRow>
      <MenuChip label="Day" value={date} valueLabel={dayLabel(date)} options={dayOptions} onPick={(d) => go(d === nowDay ? null : d)} />
      <ControlEnd>
        {isToday ? null : <TextChip onClick={() => go(null)}>Today</TextChip>}
        <IconButton icon="chevron-left" size="sm" aria-label="Previous day" onClick={() => go(shiftDay(date, -1))} />
        <IconButton icon="chevron-right" size="sm" aria-label="Next day" onClick={() => go(shiftDay(date, 1))} />
      </ControlEnd>
    </ControlRow>
  ) : (
    <div class={styles.toolbar}>
      <IconButton icon="chevron-left" aria-label="Previous day" onClick={() => go(shiftDay(date, -1))} />
      <Button onClick={() => go(null)}>Today</Button>
      <IconButton icon="chevron-right" aria-label="Next day" onClick={() => go(shiftDay(date, 1))} />
      <span class={styles.when}>{longDay(date)}</span>
      <div class={styles.grow} />
      <Button href="/rewards" icon="star" class={styles.rewardsBtn} aria-label="Rewards">
        <span class={styles.lbl}>Rewards</span>
      </Button>
      <Button variant="primary" icon="plus" aria-label="Add" onClick={() => openSheet('add-chore', { date })}>
        <span class={styles.lbl}>Add</span>
      </Button>
    </div>
  );

  if (!b || !household.data.value) {
    return (
      <section class={styles.wrap}>
        {toolbar}
        {board.error.value ? (
          <EmptyState icon="square-check-big" title="Couldn't load chores" action={<Button onClick={() => void board.refresh()}>Try again</Button>} />
        ) : (
          <div class={styles.board}>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} class={styles.col}>
                <Skeleton height={56} radius={14} />
                <Skeleton height={56} radius={14} />
                <Skeleton height={56} radius={14} />
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  const renderColumn = (c: Column, i: number) => {
    if (!phone && i >= limit) {
      return (
        <div key={c.id} class={`${styles.col}${!c.member ? ` ${styles.house}` : ''}`}>
          <Skeleton height={56} radius={14} />
          <Skeleton height={56} radius={14} />
          <Skeleton height={56} radius={14} />
        </div>
      );
    }
    const house = !c.member;
    const items = house
      ? b.occurrences.filter((o) => o.up_for_grabs)
      : b.occurrences.filter((o) => !o.up_for_grabs && o.profile_id === c.id);
    const p = house ? undefined : b.progress[c.id];
    const done = house ? b.household.done : (p?.done ?? 0);
    const total = house ? b.household.total : (p?.total ?? 0);
    const pct = total ? Math.round((done / total) * 100) : 0;
    const routines = (part: Daypart) => items.filter((o) => o.type === 'routine' && o.daypart === part);
    const parts = DAYPARTS.filter((part) => routines(part).length > 0);
    const chores = items.filter((o) => o.type === 'chore');
    const cur = p?.parts[b.daypart];
    const partyOn = isToday && !house && !!cur && cur.total > 0 && cur.done === cur.total;

    const row = (o: ChoreOccurrence) => (
      <Fragment key={occKey(o)}>
        <Task
          o={o}
          locked={isFuture}
          doneBy={house && o.done ? nameOf(o.profile_id) : undefined}
          onTick={(checked) => onTick(o, checked)}
          onOpen={() => openSheet('add-chore', { choreId: o.chore_id, date: o.date })}
        />
        {pick === occKey(o) ? (
          <div class={styles.pick}>
            <span>Who did it?</span>
            {members.map((m) => (
              <button
                key={m.id}
                type="button"
                class={styles.pickBtn}
                aria-label={m.name}
                title={m.name}
                onClick={() => {
                  setPick(null);
                  void setDone(o, true, m.id);
                }}
              >
                <Avatar member={m} size="sm" />
              </button>
            ))}
          </div>
        ) : null}
      </Fragment>
    );

    return (
      <div key={c.id} class={`${styles.col}${house ? ` ${styles.house}` : ''}`} style={personStyle(c.color)}>
        <div class={styles.ch}>
          {c.member ? <Avatar member={c.member} size="md" /> : <span class={styles.houseAv} aria-hidden="true">🏠</span>}
          <div class={styles.who}>
            <b>{c.name}</b>
            <small>{house ? 'Anyone can do these' : `${done} of ${total} done`}</small>
          </div>
          {c.member?.stars ? (
            <span class={styles.stars}>
              <Icon name="star" />
              {b.balances[c.id] ?? 0}
            </span>
          ) : null}
        </div>
        {house ? null : (
          <div class={styles.bar}>
            <i style={{ width: `${pct}%` }} />
          </div>
        )}
        <div class={styles.body}>
          {items.length === 0 ? <p class={styles.none}>{house ? 'Nothing for anyone today' : 'Nothing due'}</p> : null}
          {house ? items.map(row) : null}
          {parts.map((part) => {
            const pc = p?.parts[part];
            const complete = !!pc && pc.done === pc.total;
            const key = `${c.id}:${part}`;
            const isOpen = open[key] ?? startsOpen(date, part, complete, b.daypart);
            const toggle = () => setOpen((s) => ({ ...s, [key]: !isOpen }));
            return (
              <Fragment key={part}>
                {isOpen ? (
                  <button type="button" class={styles.secBtn} aria-expanded="true" onClick={toggle}>
                    <span aria-hidden="true">{PART[part].icon}</span> {PART[part].label} routine
                    <Icon name="chevron-down" class={styles.flip} />
                  </button>
                ) : (
                  <button
                    type="button"
                    class={`${styles.part}${complete ? ` ${styles.partDone}` : ''}`}
                    aria-expanded="false"
                    onClick={toggle}
                  >
                    <span aria-hidden="true">{PART[part].icon}</span> {PART[part].label}
                    <span class={styles.n}>
                      {pc?.done ?? 0}/{pc?.total ?? 0}
                    </span>
                    <Icon name={complete ? 'check' : 'chevron-down'} />
                  </button>
                )}
                {isOpen ? routines(part).map(row) : null}
              </Fragment>
            );
          })}
          {!house && chores.length ? <div class={styles.sec}>Chores</div> : null}
          {house ? null : chores.map(row)}
          {partyOn ? (
            <div class={styles.party}>
              <span class={styles.big} aria-hidden="true">
                🙌
              </span>
              {PART[b.daypart].label} done!
              <small>+{p?.stars_today ?? 0} stars today</small>
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <section class={styles.wrap}>
      {toolbar}
      <div class={styles.tabs} role="group" aria-label="People">
        {cols.map((c, i) => (
          <Chip
            key={c.id}
            member={{ color: c.color }}
            icon={c.member ? undefined : 'house'}
            class={c.member ? styles.tab : styles.tabIcon}
            selected={active === i}
            onClick={() => showCol(i)}
          >
            <span class={c.member ? styles.nm : styles.nmHidden}>{c.name}</span>
          </Chip>
        ))}
      </div>
      <div class={styles.board} ref={boardEl} onScroll={onBoardScroll}>
        {cols.map(renderColumn)}
      </div>
    </section>
  );
}

interface TaskProps {
  o: ChoreOccurrence;
  locked: boolean;
  /** Household chores: who ticked it */
  doneBy?: string;
  onTick: (checked: boolean) => void;
  onOpen: () => void;
}

function Task({ o, locked, doneBy, onTick, onOpen }: TaskProps) {
  const late = o.late_days > 0 && !o.done;
  const meta: ComponentChildren[] = [];
  if (o.time) meta.push(time12(o.time));
  if (late) meta.push(<span class={styles.lt}>{o.late_days === 1 ? '1 day late' : `${o.late_days} days late`}</span>);
  if (o.stars > 0)
    meta.push(
      <span class={styles.s}>
        <Icon name="star" />
        {o.stars}
      </span>,
    );
  if (o.notes) meta.push(o.notes);
  if (doneBy) meta.push(`Done by ${doneBy}`);
  return (
    <div class={`${styles.task}${o.done ? ` ${styles.done}` : ''}${late ? ` ${styles.late}` : ''}`}>
      <div class={styles.em} aria-hidden="true">
        {o.emoji ?? '✔️'}
      </div>
      <button type="button" class={styles.tx} onClick={onOpen}>
        <b>{o.title}</b>
        {meta.length ? (
          <small>
            {meta.map((m, i) => (
              <Fragment key={i}>
                {i > 0 ? ' · ' : null}
                {m}
              </Fragment>
            ))}
          </small>
        ) : null}
      </button>
      <Check checked={o.done} label={o.title} disabled={locked} onChange={onTick} />
    </div>
  );
}
