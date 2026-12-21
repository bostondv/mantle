import { Avatar } from '@fd/ui';
import { useLayout } from '../../layout.ts';
import { now, tick, today } from '../../clock.ts';
import { openSheet } from '../../sheets.ts';
import { navigate } from '../../router.ts';
import { CalStatus, CalToolbar, EventButton, TaskButton, useCalHeader } from './Common.tsx';
import {
  bucket,
  calendarPeople,
  dateParam,
  endHour,
  eventStyle,
  FAMILY,
  hiddenPeople,
  isPast,
  longDay,
  calHref,
  mediumDay,
  nowHour,
  startHour,
  useDueTasks,
  useEvents,
  useMembers,
  type Ev,
} from './cal.ts';
import common from './Common.module.css';
import styles from './Day.module.css';

interface Lane {
  id: string;
  name: string;
  color: string;
}

/** Hour label as in the mock: 8 AM, 12 PM. */
const hourLabel = (h: number) => `${h % 12 || 12} ${h >= 12 ? 'PM' : 'AM'}`;

/**
 * A lane holds its person's events (an event with two people shows in both columns). The Family lane holds the events
 * nobody with a calendar is on: the whole family, or only someone without a calendar.
 */
const inLane = (lane: Lane, e: Ev, peopleIds: Set<string>) =>
  lane.id === FAMILY.id ? !e.members.some((m) => peopleIds.has(m.id)) : e.members.some((m) => m.id === lane.id);

/** Most events side by side in one lane: more would be slivers nobody can read or hit. The rest are "+N" (the schedule lists them). */
const MAX_COLS = { phone: 2, wide: 3 };
/** Width kept free at the right of a pile-up for its "+N" button, px. */
const MORE_W = 52;

interface Placed {
  e: Ev;
  s: number;
  en: number;
  col: number;
  /** columns shown in this event's cluster (a run of overlapping events), at most the cap */
  cols: number;
  /** the cluster has a "+N" button on its right, so its columns share what is left of the lane */
  more: boolean;
}
interface More {
  /** events of the cluster that did not get a column */
  n: number;
  top: number;
}

/**
 * Places a lane's timed events side by side where they overlap: each event takes the first column whose last event
 * has already ended. A cluster is a run of events that overlap one another, and it is as wide as its own overlap (not the
 * lane's busiest moment). A cluster that needs more than `maxCols` columns shows the first `maxCols` and a "+N" for the rest.
 */
function packLane(timed: Ev[], day: string, maxCols: number): { items: Placed[]; more: More[] } {
  const items: Placed[] = [];
  const more: More[] = [];
  let ends: number[] = [];
  let group: Array<{ e: Ev; s: number; en: number; col: number }> = [];
  let clusterEnd = -Infinity;
  const close = () => {
    if (group.length === 0) return;
    const cols = Math.min(ends.length, maxCols);
    const kept = group.filter((g) => g.col < maxCols);
    const extra = group.length - kept.length;
    for (const g of kept) items.push({ ...g, cols, more: extra > 0 });
    if (extra > 0) more.push({ n: extra, top: Math.min(...group.map((g) => g.s)) });
    group = [];
    ends = [];
  };
  for (const e of timed) {
    const s = startHour(e, day);
    const en = endHour(e, day);
    if (s >= clusterEnd) close();
    clusterEnd = group.length === 0 ? en : Math.max(clusterEnd, en);
    let col = ends.findIndex((x) => x <= s);
    if (col < 0) {
      col = ends.length;
      ends.push(en);
    } else {
      ends[col] = en;
    }
    group.push({ e, s, en, col });
  }
  close();
  return { items, more };
}

/** One day as a column per person (the mock's day view). On phones the board is wider than the screen and scrolls sideways. */
export default function Day() {
  void tick.value; // re-render every 30 s so the now line moves
  const anchor = dateParam();
  const members = useMembers();
  useCalHeader(longDay(anchor), mediumDay(anchor), calendarPeople(members));
  const q = useEvents(anchor, anchor);
  const events = q.data.value?.events;
  const due = useDueTasks(anchor, anchor);
  const t = now();
  const todayDay = today();
  const maxCols = useLayout() === 'phone' ? MAX_COLS.phone : MAX_COLS.wide;

  // one column per person with a calendar, then Family; the person filter hides columns
  const people = calendarPeople(members);
  const peopleIds = new Set(people.map((m) => m.id));
  const off = hiddenPeople();
  const lanes: Lane[] = [
    ...people.filter((m) => !off.includes(m.id)).map((m) => ({ id: m.id, name: m.name, color: m.color })),
    ...(off.includes(FAMILY.id) ? [] : [{ id: FAMILY.id, name: FAMILY.name, color: FAMILY.color }]),
  ];
  const day = bucket(events ?? [], [anchor]).get(anchor) ?? { allDay: [], timed: [] };
  const ready = events !== undefined && members !== undefined && due.ready;
  const tasks = [...due.tasks].sort((a, b) => Number(a.completed) - Number(b.completed));

  // the timeline covers 7 AM to 9 PM, widened to take in anything earlier or later
  const starts = day.timed.map((e) => startHour(e, anchor));
  const ends = day.timed.map((e) => endHour(e, anchor));
  const START = Math.floor(Math.min(7, ...starts));
  const END = Math.ceil(Math.max(21, ...ends));
  const span = END - START;
  const pct = (h: number) => ((h - START) / span) * 100;
  const hours = Array.from({ length: END - START - 1 }, (_, i) => START + 1 + i);
  const cols = `64px repeat(${Math.max(1, lanes.length)}, minmax(0, 1fr))`;
  const nowH = nowHour(t);
  const showNow = anchor === todayDay && nowH >= START && nowH <= END;

  return (
    <div class={common.cal}>
      <CalToolbar view="day" anchor={anchor} range={anchor === todayDay ? 'Today' : mediumDay(anchor)} people={people} warnings={q.data.value?.warnings} cachedAt={q.data.value?.cached_at} />
      <CalStatus q={q} />
      {ready ? (
        <div class={styles.dayview}>
          <div class={styles.board}>
            <div class={styles.row} style={{ gridTemplateColumns: cols }}>
              <div />
              {lanes.map((lane) => (
                <div key={lane.id} class={styles.colhead}>
                  <Avatar member={lane} size="sm" />
                  <span>{lane.name}</span>
                </div>
              ))}
            </div>
            <div class={styles.row} style={{ gridTemplateColumns: cols }}>
              <div />
              {lanes.map((lane) => (
                <div key={lane.id} class={styles.alld}>
                  {day.allDay.filter((e) => inLane(lane, e, peopleIds)).map((e) => (
                    <EventButton key={e.id} e={e} day={anchor} />
                  ))}
                </div>
              ))}
            </div>
            {tasks.length ? (
              <div class={styles.tasks} role="group" aria-label="To-dos due">
                {tasks.map((tk) => (
                  <TaskButton key={tk.id} t={tk} />
                ))}
              </div>
            ) : null}
            <div class={styles.body} style={{ gridTemplateColumns: cols }}>
              <div class={styles.gutter}>
                {hours.map((h) => (
                  <span key={h} class={styles.hour} style={{ top: `${pct(h)}%` }}>
                    {hourLabel(h)}
                  </span>
                ))}
              </div>
              {lanes.map((lane) => {
                const { items, more } = packLane(day.timed.filter((e) => inLane(lane, e, peopleIds)), anchor, maxCols);
                return (
                  <div key={lane.id} class={styles.lane} style={{ backgroundSize: `100% ${100 / span}%` }}>
                    {items.map(({ e, s, en, col, cols: n, more: reserve }) => (
                      <button
                        key={e.id}
                        type="button"
                        class={`${styles.block}${isPast(e, t) ? ` ${styles.past}` : ''}`}
                        style={{
                          ...eventStyle(e),
                          top: `${pct(s)}%`,
                          height: `max(${pct(en) - pct(s)}%, var(--hit))`,
                          left: `calc((100% - ${reserve ? MORE_W : 0}px) * ${col / n} + 4px)`,
                          width: `calc((100% - ${reserve ? MORE_W : 0}px) / ${n} - 8px)`,
                        }}
                        onClick={() => openSheet('add-event', { eventId: e.id })}
                      >
                        <b>{e.title}</b>
                        {en - s >= 0.8 && e.location ? <small>{e.location}</small> : null}
                      </button>
                    ))}
                    {more.map((m) => (
                      <button
                        key={`more-${m.top}`}
                        type="button"
                        class={styles.more}
                        style={{ top: `${pct(m.top)}%` }}
                        aria-label={`${m.n} more events, open the schedule`}
                        onClick={() => navigate(calHref('schedule', anchor))}
                      >
                        +{m.n}
                      </button>
                    ))}
                  </div>
                );
              })}
              {showNow ? <div class={styles.now} style={{ top: `${pct(nowH)}%` }} aria-hidden="true" /> : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
