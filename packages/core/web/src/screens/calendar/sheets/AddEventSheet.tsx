import { useEffect, useState } from 'preact/hooks';
import type { CalendarEventsResponse } from '@fd/shared';
import { Button, Chip, Icon, Select, Sheet, Skeleton, TextArea, TextField, Toggle, confirmSheet, toast } from '@fd/ui';
import { api, ApiError } from '../../../api.ts';
import { timezone, today } from '../../../clock.ts';
import { useWhoIsAdding, WhoIsAddingRow } from '../../../shell/WhoIsAdding.tsx';
import type { SheetProps } from '../../../sheets.ts';
import { addDays, calendarPeople, daysBetween, endHHMM, findCached, invalidateCalendar, isDay, occurrenceDay, startDay, startHHMM, useMembers, zonedIso, type Ev } from '../cal.ts';
import styles from './AddEventSheet.module.css';

type Repeat = 'none' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
const REPEAT_OPTIONS = [
  { value: 'none', label: "Doesn't repeat" },
  { value: 'DAILY', label: 'Every day' },
  { value: 'WEEKLY', label: 'Every week' },
  { value: 'MONTHLY', label: 'Every month' },
  { value: 'YEARLY', label: 'Every year' },
];

/** What the form holds. Timed events: `from`/`to` are the first and last day, `startTime`/`endTime` household wall times. */
interface Draft {
  title: string;
  allDay: boolean;
  from: string;
  to: string;
  startTime: string;
  endTime: string;
  members: string[];
  location: string;
  notes: string;
  repeat: Repeat;
}

/** The API body (EventFields). All-day `end` is exclusive, so the last day is shown inclusive and sent plus one. */
interface Body {
  title: string;
  all_day: boolean;
  start: string;
  end: string;
  member_ids: string[];
  location: string | null;
  notes: string | null;
  rrule: string | null;
}

const freqOf = (rule: string | null | undefined): Repeat | undefined => {
  const m = /FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i.exec(rule ?? '');
  return m ? (m[1]!.toUpperCase() as Repeat) : undefined;
};

const blankDraft = (day: string): Draft => ({
  title: '',
  allDay: false,
  from: day,
  to: day,
  startTime: '09:00',
  endTime: '10:00',
  members: [],
  location: '',
  notes: '',
  repeat: 'none',
});

function draftOf(ev: Ev): Draft {
  return {
    title: ev.title,
    allDay: ev.all_day,
    from: ev.all_day ? ev.start : startDay(ev),
    to: ev.all_day ? addDays(ev.end, -1) : ev.end.slice(0, 10),
    startTime: ev.all_day ? '09:00' : startHHMM(ev),
    endTime: ev.all_day ? '10:00' : endHHMM(ev),
    members: ev.members.map((m) => m.id),
    location: ev.location ?? '',
    notes: ev.notes ?? '',
    repeat: freqOf(ev.rrule) ?? 'none',
  };
}

/** The API body for a draft, or the first problem with it. An edited repeat keeps its original rule (BYDAY and so on) if its frequency is unchanged. */
function toBody(d: Draft, ev?: Ev): { body: Body } | { error: string } {
  const title = d.title.trim();
  if (!title) return { error: 'Give the event a title.' };
  let start: string;
  let end: string;
  if (d.allDay) {
    if (d.to < d.from) return { error: 'The last day is before the first day.' };
    start = d.from;
    end = addDays(d.to, 1);
  } else {
    start = zonedIso(d.from, d.startTime, timezone.value);
    end = zonedIso(d.to, d.endTime, timezone.value);
    if (Date.parse(end) <= Date.parse(start)) return { error: 'The end is before the start.' };
  }
  const rrule = d.repeat === 'none' ? null : ev?.rrule && freqOf(ev.rrule) === d.repeat ? ev.rrule : `FREQ=${d.repeat}`;
  return {
    body: {
      title,
      all_day: d.allDay,
      start,
      end,
      member_ids: d.members,
      location: d.location.trim() || null,
      notes: d.notes.trim() || null,
      rrule,
    },
  };
}

/**
 * Add event, or edit one. `date` pre-fills a new event's day. `eventId` opens that event for editing (an occurrence
 * id edits the whole series, and its day tells the Worker which occurrence was shown).
 */
export default function AddEventSheet({ close, ...props }: SheetProps) {
  const eventId = typeof props.eventId === 'string' ? props.eventId : undefined;
  if (eventId) return <EditSheet eventId={eventId} close={close} />;
  const day = typeof props.date === 'string' && isDay(props.date) ? props.date : today();
  return <EventForm day={day} close={close} />;
}

/** Looks the event up in the calendar already on screen, else fetches its day. */
function EditSheet({ eventId, close }: { eventId: string; close: () => void }) {
  const [found, setFound] = useState<Ev | null | undefined>(() => findCached(eventId));
  useEffect(() => {
    if (found !== undefined) return;
    const day = occurrenceDay(eventId) ?? today();
    let live = true;
    api
      .getData<CalendarEventsResponse>(`/api/calendar/events?from=${day}&to=${day}`)
      .then((r) => {
        if (live) setFound(r.events.find((e) => e.id === eventId) ?? null);
      })
      .catch(() => {
        if (live) setFound(null);
      });
    return () => {
      live = false;
    };
  }, []);

  if (found === undefined) {
    return (
      <Sheet title="Edit event" onClose={close} size="lg" phoneFull>
        <Skeleton height={44} />
        <Skeleton height={120} radius={16} class={styles.gap} />
      </Sheet>
    );
  }
  if (found === null) {
    return (
      <Sheet title="Edit event" onClose={close} size="lg" phoneFull footer={<Button onClick={close}>Close</Button>}>
        <p class={styles.note}>That event isn't on the calendar any more.</p>
      </Sheet>
    );
  }
  return <EventForm key={found.id} ev={found} close={close} />;
}

function EventForm({ ev, day, close }: { ev?: Ev; day?: string; close: () => void }) {
  // only people with a calendar can be chosen or are on an event (ev.members has no one else), so saving drops anyone without one
  const members = calendarPeople(useMembers());
  const [who, setWho] = useWhoIsAdding();
  const [d, setD] = useState<Draft>(() => (ev ? draftOf(ev) : blankDraft(day ?? today())));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const repeating = !!ev && !!(ev.rrule || ev.series_id);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  // moving the first day moves the last day too, so the length of the event holds
  const setFrom = (v: string) => {
    if (isDay(v)) setD((x) => ({ ...x, from: v, to: addDays(x.to, daysBetween(x.from, v)) }));
  };
  const setTo = (v: string) => {
    if (isDay(v)) set('to', v);
  };
  const setTime = (k: 'startTime' | 'endTime', v: string) => {
    if (v) set(k, v);
  };
  const toggleAllDay = (on: boolean) => setD((x) => ({ ...x, allDay: on, to: x.to < x.from ? x.from : x.to }));
  const toggleMember = (id: string) => set('members', d.members.includes(id) ? d.members.filter((m) => m !== id) : [...d.members, id]);

  const save = async () => {
    const built = toBody(d, ev);
    if ('error' in built) {
      setError(built.error);
      return;
    }
    setBusy('save');
    setError('');
    try {
      if (ev) {
        const occ = occurrenceDay(ev.id);
        await api.patch(`/api/calendar/events/${encodeURIComponent(ev.id)}?scope=all${occ ? `&date=${occ}` : ''}`, built.body);
      } else {
        await api.post('/api/calendar/events', { ...built.body, added_by: who });
      }
      // The write is done: close now and let the calendar catch up in the background (a refetch can be slow).
      close();
      toast(ev ? 'Event saved' : 'Event added');
      void invalidateCalendar();
    } catch (err) {
      setBusy(null);
      setError(err instanceof ApiError && err.status === 400 ? 'Check the title and times, then try again.' : "Couldn't save that event. Try again.");
    }
  };

  const remove = async () => {
    if (!ev) return;
    const ok = await confirmSheet({
      title: repeating ? 'Delete every repeat of this event?' : `Delete ${ev.title}?`,
      body: "This can't be undone.",
    });
    if (!ok) return;
    setBusy('delete');
    setError('');
    try {
      await api.del(`/api/calendar/events/${encodeURIComponent(ev.id)}?scope=all`);
      close();
      toast('Event deleted');
      void invalidateCalendar();
    } catch {
      setBusy(null);
      setError("Couldn't delete that event. Try again.");
    }
  };

  const footer = (
    <>
      {ev ? (
        <Button variant="ghost" icon="trash-2" class={styles.end} disabled={busy !== null} loading={busy === 'delete'} onClick={() => void remove()}>
          Delete
        </Button>
      ) : null}
      <Button disabled={busy !== null} onClick={close}>
        Cancel
      </Button>
      <Button variant="primary" disabled={busy !== null} loading={busy === 'save'} onClick={() => void save()}>
        Save event
      </Button>
    </>
  );

  return (
    <Sheet title={ev ? 'Edit event' : 'New event'} onClose={close} size="lg" phoneFull footer={footer}>
      <input
        class={styles.title}
        type="text"
        placeholder="Event title"
        aria-label="Title"
        maxLength={200}
        autofocus={!ev}
        value={d.title}
        onInput={(e) => set('title', e.currentTarget.value)}
      />

      <div class={styles.members} role="group" aria-label="Who">
        <Chip size="md" icon="users" selected={d.members.length === 0} onClick={() => set('members', [])}>
          Family
        </Chip>
        {members.map((m) => (
          <Chip key={m.id} size="md" member={m} selected={d.members.includes(m.id)} onClick={() => toggleMember(m.id)}>
            {m.name}
          </Chip>
        ))}
      </div>

      <div class={styles.row}>
        <Icon name="clock" />
        <div class={styles.when}>
          <input class={`fd-input ${styles.in}`} type="date" aria-label="Starts on" value={d.from} onInput={(e) => setFrom(e.currentTarget.value)} />
          {d.allDay ? null : (
            <input class={`fd-input ${styles.in}`} type="time" step={900} aria-label="Start time" value={d.startTime} onInput={(e) => setTime('startTime', e.currentTarget.value)} />
          )}
          <span class={styles.arrow}>→</span>
          {d.allDay ? null : (
            <input class={`fd-input ${styles.in}`} type="date" aria-label="Ends on" value={d.to} onInput={(e) => setTo(e.currentTarget.value)} />
          )}
          {d.allDay ? (
            <input class={`fd-input ${styles.in}`} type="date" aria-label="Last day" value={d.to} onInput={(e) => setTo(e.currentTarget.value)} />
          ) : (
            <input class={`fd-input ${styles.in}`} type="time" step={900} aria-label="End time" value={d.endTime} onInput={(e) => setTime('endTime', e.currentTarget.value)} />
          )}
        </div>
      </div>

      <div class={styles.row}>
        <span />
        <div class={styles.toggle}>
          <span>All day</span>
          <Toggle checked={d.allDay} label="All day" onChange={toggleAllDay} />
        </div>
      </div>

      <div class={styles.row}>
        <Icon name="repeat" />
        <Select aria-label="Repeat" options={REPEAT_OPTIONS} value={d.repeat} onValue={(v) => set('repeat', v as Repeat)} />
      </div>
      {repeating ? <p class={styles.note}>Changes apply to every repeat of this event.</p> : null}

      <div class={styles.row}>
        <Icon name="map-pin" />
        <TextField aria-label="Location" placeholder="Add a location" maxLength={200} value={d.location} onValue={(v) => set('location', v)} />
      </div>

      <div class={styles.row}>
        <Icon name="file-text" />
        <TextArea aria-label="Notes" placeholder="Add a note" rows={3} maxLength={2000} value={d.notes} onValue={(v) => set('notes', v)} />
      </div>

      {ev ? null : <WhoIsAddingRow value={who} onChange={setWho} />}
      {error ? (
        <p class={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </Sheet>
  );
}
