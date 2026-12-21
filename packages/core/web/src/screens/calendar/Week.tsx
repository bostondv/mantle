import { agendaWindow } from '../../agendaWindow.ts';
import { now, today } from '../../clock.ts';
import { useLayout } from '../../layout.ts';
import { CalStatus, CalToolbar, EventButton, TaskButton, useCalHeader } from './Common.tsx';
import { addDays, bucket, byDueDay, calHref, calendarPeople, dateParam, dayNum, hiddenPeople, isPast, isShown, longDay, monthLong, useDueTasks, useEvents, useMembers, weekdayShort, weekRange, weekStart } from './cal.ts';
import common from './Common.module.css';
import styles from './Week.module.css';

/** Events listed per day before "+N more" on a tablet or wider. */
const WEEK_CAP = 6;

/** Seven day cards (phones: a list of days). Each card shows its all-day events, then timed events in order. */
export default function Week() {
  const anchor = dateParam();
  const monday = weekStart(anchor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const people = calendarPeople(useMembers());
  useCalHeader(monthLong(monday), weekRange(monday), people);
  const q = useEvents(monday, addDays(monday, 6));
  const events = q.data.value?.events;
  const due = useDueTasks(monday, addDays(monday, 6));
  const tasksBy = byDueDay(due.tasks, days);
  const off = hiddenPeople();
  const byDay = bucket(events?.filter((e) => isShown(e, people, off)) ?? [], days);
  const todayDay = today();
  const t = now();
  // A busy day must not stretch its column: wide screens list a few events and a "+N more" that opens the day (phones list every day in full)
  const cap = useLayout() === 'phone' ? Infinity : WEEK_CAP;

  return (
    <div class={common.cal}>
      <CalToolbar view="week" anchor={anchor} range={weekRange(monday)} people={people} warnings={q.data.value?.warnings} cachedAt={q.data.value?.cached_at} />
      <CalStatus q={q} />
      {events && due.ready ? (
        <div class={styles.week}>
          {days.map((d, i) => {
            const b = byDay.get(d)!;
            const allDay = b.allDay.slice(0, cap);
            const tasks = (tasksBy.get(d) ?? []).slice(0, Math.max(0, cap - allDay.length));
            const room = Math.max(0, cap - allDay.length - tasks.length);
            const { shown, hidden } =
              d === todayDay ? agendaWindow(b.timed, (e) => isPast(e, t), room) : { shown: b.timed.slice(0, room), hidden: Math.max(0, b.timed.length - room) };
            const more = hidden + (b.allDay.length - allDay.length) + ((tasksBy.get(d) ?? []).length - tasks.length);
            return (
              <section
                key={d}
                class={`${styles.day}${d === todayDay ? ` ${styles.today}` : ''}${i >= 5 ? ` ${styles.weekend}` : ''}`}
                aria-label={longDay(d)}
              >
                <div class={styles.dh}>
                  <b>{dayNum(d)}</b>
                  <span>{weekdayShort(d)}</span>
                </div>
                {allDay.map((e) => (
                  <EventButton key={e.id} e={e} day={d} />
                ))}
                {tasks.map((tk) => (
                  <TaskButton key={tk.id} t={tk} />
                ))}
                {shown.map((e) => (
                  <EventButton key={e.id} e={e} day={d} past={isPast(e, t)} />
                ))}
                {more > 0 ? (
                  <a class={styles.more} href={calHref('day', d)}>
                    +{more} more
                  </a>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
