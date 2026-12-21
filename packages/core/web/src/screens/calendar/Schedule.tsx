import { Button } from '@fd/ui';
import { now, today } from '../../clock.ts';
import { ShowMore } from '../../lib/ShowMore.tsx';
import { useIncremental } from '../../lib/useIncremental.ts';
import { CalStatus, CalToolbar, EventButton, useCalHeader } from './Common.tsx';
import { addDays, bucket, calendarPeople, dateParam, dayNum, hiddenPeople, isPast, isShown, mediumDay, monthLong, useEvents, useMembers, weekdayShort, type Ev } from './cal.ts';
import common from './Common.module.css';
import styles from './Schedule.module.css';

/** Days fetched per chunk; each chunk is its own range query, so scrolling on never refetches what is already there. */
const CHUNK = 14;
/** chunks fetched at first (4 weeks); one more (2 weeks) each time the end comes into view */
const FIRST_CHUNKS = 2;
const MAX_CHUNKS = 26;

/** The days of one chunk that have events, each under a header; days with nothing are skipped. */
function Days({ events, from }: { events: Ev[]; from: string }) {
  const people = calendarPeople(useMembers());
  const off = hiddenPeople();
  const days = Array.from({ length: CHUNK }, (_, i) => addDays(from, i));
  const byDay = bucket(events.filter((e) => isShown(e, people, off)), days);
  const todayDay = today();
  const t = now();
  return (
    <>
      {days.map((d) => {
        const b = byDay.get(d)!;
        if (b.allDay.length + b.timed.length === 0) return null;
        return (
          <section key={d} class={`${styles.day}${d === todayDay ? ` ${styles.today}` : ''}`} aria-label={mediumDay(d)}>
            <div class={styles.dh}>
              <b>{dayNum(d)}</b>
              <span>{weekdayShort(d)}</span>
            </div>
            <div class={styles.evs}>
              {b.allDay.map((e) => (
                <EventButton key={e.id} e={e} day={d} />
              ))}
              {b.timed.map((e) => (
                <EventButton key={e.id} e={e} day={d} past={isPast(e, t)} />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** A later chunk: fetches its own range. */
function Chunk({ from }: { from: string }) {
  const q = useEvents(from, addDays(from, CHUNK - 1));
  if (q.error.value && !q.data.value) {
    return (
      <Button onClick={() => void q.refresh()} icon="repeat">
        Try again
      </Button>
    );
  }
  return q.data.value ? <Days events={q.data.value.events} from={from} /> : <p class={`${styles.loading} ${styles.chunkLoading}`}>Loading…</p>;
}

/** Google Calendar's schedule: events under day headers from the day on screen, empty days skipped, more as you scroll. */
export default function Schedule() {
  const anchor = dateParam();
  const members = useMembers();
  const people = calendarPeople(members);
  useCalHeader(monthLong(anchor), 'Schedule', people, false);
  const q = useEvents(anchor, addDays(anchor, CHUNK - 1));
  // the next two weeks load when the end nears, but only once the first four have been drawn and the screen has settled
  const inc = useIncremental(MAX_CHUNKS, { first: FIRST_CHUNKS, step: 1, ready: q.data.value !== undefined, resetKey: anchor });
  const chunks = inc.count;

  const first = q.data.value?.events;
  return (
    <div class={common.cal}>
      <CalToolbar view="schedule" anchor={anchor} range={anchor === today() ? 'From today' : `From ${mediumDay(anchor)}`} people={people} warnings={q.data.value?.warnings} cachedAt={q.data.value?.cached_at} />
      <CalStatus q={q} />
      {first && members ? (
        <div class={styles.list}>
          <Days events={first} from={anchor} />
          {Array.from({ length: chunks - 1 }, (_, i) => (
            <Chunk key={i} from={addDays(anchor, CHUNK * (i + 1))} />
          ))}
          <ShowMore inc={inc} class={styles.end} />
          {inc.hasMore ? null : <p class={styles.loading}>That's as far ahead as the schedule goes.</p>}
        </div>
      ) : null}
    </div>
  );
}
