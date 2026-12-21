import { Button, Icon, personStyle } from '@fd/ui';
import { now, today } from '../../clock.ts';
import { useCoarsePointer, useLayout } from '../../layout.ts';
import { openSheet } from '../../sheets.ts';
import { CalStatus, CalToolbar, EventButton, MealMark, TaskButton, useCalHeader } from './Common.tsx';
import {
  addDays,
  birthdayName,
  bucket,
  byDueDay,
  isTaskEv,
  taskAsEv,
  useDueTasks,
  calendarPeople,
  calHref,
  dateParam,
  dayNum,
  daysBetween,
  daysInMonth,
  eventStyle,
  hiddenPeople,
  isBirthday,
  isPast,
  isShown,
  longDay,
  monthLong,
  monthStart,
  startHHMM,
  type Ev,
  useEvents,
  useMembers,
  weekSegments,
  weekStart,
  type Segment,
} from './cal.ts';
import common from './Common.module.css';
import styles from './Month.module.css';

/** '16:30' -> '4:30', '09:00' -> '9' */
const shortTime = (e: Ev) => {
  const [h, m] = startHHMM(e).split(':').map(Number) as [number, number];
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
};

const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * The month grid. Each week is a row of day cells with event bars on top: a multi-day event is one bar across its
 * days, timed events are one-line bars, and a day with more than fit shows "+N". Phones: the cells are links and
 * the selected day's events sit underneath, as in Google Calendar.
 */
export default function Month() {
  const phone = useLayout() === 'phone';
  // a finger (phone, tablet, frame) taps the day cell, which carries its bars and "+N": 18 px bars are no 44 px targets. A mouse clicks each bar.
  const coarse = useCoarsePointer();
  const cells = phone || coarse;
  const maxLanes = phone ? 3 : 4;
  const anchor = dateParam();
  const first = monthStart(anchor);
  const start = weekStart(first);
  const weeks = Math.ceil((daysBetween(start, first) + daysInMonth(anchor)) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
  const people = calendarPeople(useMembers());
  useCalHeader(monthLong(anchor), monthLong(anchor), people);
  const q = useEvents(start, addDays(start, weeks * 7 - 1));
  const events = q.data.value?.events;
  const due = useDueTasks(start, addDays(start, weeks * 7 - 1));
  const off = hiddenPeople();
  const shown = events?.filter((e) => isShown(e, people, off)) ?? [];
  // open to-dos are bars on their due day after the events; ticked ones are left out of the grid (the selected-day list below still has them)
  const tasksBy = byDueDay(due.tasks, days);
  const openTasks = due.tasks.filter((x) => !x.completed);
  const taskOf = new Map(openTasks.map((x) => [`task:${x.id}`, x]));
  const barEvents = [...shown, ...openTasks.map(taskAsEv)];
  const byDay = bucket(shown, days);
  const todayDay = today();
  const t = now();
  // each week gets the height its lanes need (day number, bars, "+N" row); the rest is shared out, and the grid scrolls if it can't fit
  const plans = Array.from({ length: weeks }, (_, w) => weekSegments(barEvents, days.slice(w * 7, w * 7 + 7)));
  const lanesOf = (segs: Segment[]) => Math.min(maxLanes, segs.reduce((n, g) => Math.max(n, g.lane + 1), 0));
  const rows = plans.map((segs) => 34 + lanesOf(segs) * 22 + (segs.some((g) => g.lane >= maxLanes) ? 18 : 6));
  const selected = byDay.get(anchor) ?? { allDay: [], timed: [] };
  const inMonth = (d: string) => d.slice(0, 7) === first.slice(0, 7);

  return (
    <div class={common.cal}>
      <CalToolbar view="month" anchor={anchor} range={monthLong(anchor)} people={people} warnings={q.data.value?.warnings} cachedAt={q.data.value?.cached_at} />
      <CalStatus q={q} />
      {events && due.ready ? (
        <div class={styles.wk}>
          <div class={styles.mhead}>
            {NAMES.map((n) => (
              <div key={n}>{n}</div>
            ))}
          </div>
          <div class={styles.grid} style={phone ? undefined : { gridTemplateRows: rows.map((h) => `minmax(${h}px, 1fr)`).join(' ') }}>
            {Array.from({ length: weeks }, (_, w) => {
              const wdays = days.slice(w * 7, w * 7 + 7);
              const segs = plans[w]!;
              const lanes = lanesOf(segs);
              const hidden = wdays.map((_, c) => segs.filter((g) => g.lane >= maxLanes && c >= g.col && c < g.col + g.span).length);
              return (
                <div key={wdays[0]} class={styles.week} style={{ gridTemplateRows: `${phone ? 28 : 34}px repeat(${lanes}, ${phone ? 19 : 22}px) auto 1fr` }}>
                  {wdays.map((d, c) => {
                    const cls = `${styles.cell}${inMonth(d) ? '' : ` ${styles.out}`}${d === todayDay ? ` ${styles.today}` : ''}${phone && d === anchor ? ` ${styles.sel}` : ''}`;
                    const pos = { gridColumn: c + 1 };
                    return cells ? (
                      <a key={d} href={calHref(phone ? 'month' : 'day', d)} class={cls} style={pos} aria-label={longDay(d)} aria-current={phone && d === anchor ? 'date' : undefined}>
                        <span class={styles.num}>{dayNum(d)}</span>
                      </a>
                    ) : (
                      <div key={d} class={cls} style={pos}>
                        <a class={styles.num} href={calHref('day', d)} aria-label={longDay(d)}>
                          {dayNum(d)}
                        </a>
                      </div>
                    );
                  })}
                  {segs
                    .filter((g) => g.lane < maxLanes)
                    .map((g) => {
                      // a birthday is read-only: a ringed bar with a cake, never a button
                      const task = isTaskEv(g.e) ? taskOf.get(g.e.id) : undefined;
                      const birthday = isBirthday(g.e);
                      const cls = [
                        styles.bar,
                        task ? styles.taskBar : birthday ? styles.birthdayBar : g.e.all_day || g.span > 1 || g.fromPrev ? styles.fill : styles.line,
                        g.fromPrev ? styles.fromPrev : '',
                        g.toNext ? styles.toNext : '',
                        !g.e.all_day && isPast(g.e, t) ? styles.past : '',
                      ].join(' ');
                      const pos = { ...(task ? (task.list_color ? personStyle(task.list_color) : undefined) : eventStyle(g.e)), gridColumn: `${g.col + 1} / span ${g.span}`, gridRow: g.lane + 2 };
                      const label = task ? (
                        <>
                          {task.list_emoji ? <span class={styles.emo}>{task.list_emoji}</span> : null}
                          {task.title}
                        </>
                      ) : birthday ? (
                        <>
                          <Icon name="cake" class={`i ${styles.cake}`} />
                          {`${birthdayName(g.e)} turns ${g.e.age ?? ''}`}
                        </>
                      ) : (
                        <>
                          <MealMark e={g.e} />
                          {!phone && !g.e.all_day && !g.fromPrev && g.span === 1 ? <span class={styles.time}>{shortTime(g.e)} </span> : null}
                          {g.e.title}
                        </>
                      );
                      return cells || birthday ? (
                        <span key={`${g.e.id}-${g.col}`} class={`${cls} ${styles.passive}`} style={pos}>
                          {label}
                        </span>
                      ) : (
                        <button key={`${g.e.id}-${g.col}`} type="button" class={cls} style={pos} onClick={() => (task ? openSheet('list-task', { listId: task.list_id, itemId: task.id }) : openSheet('add-event', { eventId: g.e.id }))}>
                          {label}
                        </button>
                      );
                    })}
                  {hidden.map((n, c) =>
                    n > 0 ? (
                      cells ? (
                        <span key={c} class={`${styles.more} ${styles.passive}`} style={{ gridColumn: c + 1, gridRow: lanes + 2 }}>
                          +{n}
                        </span>
                      ) : (
                        <a key={c} class={styles.more} href={calHref('day', wdays[c]!)} style={{ gridColumn: c + 1, gridRow: lanes + 2 }}>
                          +{n} more
                        </a>
                      )
                    ) : null,
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
      {phone && events && due.ready ? (
        <section class={styles.selected} aria-label={longDay(anchor)}>
          <h2 class={styles.dayLabel}>{longDay(anchor)}</h2>
          {selected.allDay.map((e) => (
            <EventButton key={e.id} e={e} day={anchor} />
          ))}
          {selected.timed.map((e) => (
            <EventButton key={e.id} e={e} day={anchor} past={isPast(e, t)} />
          ))}
          {(tasksBy.get(anchor) ?? []).map((tk) => (
            <TaskButton key={tk.id} t={tk} />
          ))}
          {selected.allDay.length + selected.timed.length + (tasksBy.get(anchor)?.length ?? 0) === 0 ? (
            <div class={styles.noneRow}>
              <p class={styles.none}>Nothing on the calendar this day.</p>
              <Button size="sm" icon="plus" onClick={() => openSheet('add-event', { date: anchor })}>
                Add an event
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
