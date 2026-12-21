// Add or edit a chore or routine (design/mocks/add-chore.html). openSheet('add-chore', {date?, choreId?}): with choreId
// the sheet edits that chore; `date` is the day it was opened on (the scope "this" and "following" start there).
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Chore, ChoreResponse, ChoreScope, ChoreType, CreateChoreRequest, Daypart, HouseholdResponse } from '@fd/shared';
import { Button, Chip, Icon, Segmented, Sheet, Spinner, Stepper, TextField, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { today } from '../../../clock.ts';
import { refresh, useQuery } from '../../../data.ts';
import type { SheetProps } from '../../../sheets.ts';
import { useWhoIsAdding, WhoIsAddingRow } from '../../../shell/WhoIsAdding.tsx';
import { codeOf } from '../request.ts';
import styles from './AddChoreSheet.module.css';

type Repeat = 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly';

const REPEATS: { value: Repeat; label: string }[] = [
  { value: 'once', label: 'Once' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];
const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAYPARTS: { value: Daypart; label: string; icon: string }[] = [
  { value: 'morning', label: 'Morning', icon: '☀️' },
  { value: 'afternoon', label: 'Afternoon', icon: '🌤️' },
  { value: 'evening', label: 'Evening', icon: '🌙' },
];
const KINDS: { value: ChoreType; label: string }[] = [
  { value: 'chore', label: 'Chore' },
  { value: 'routine', label: 'Routine' },
];
const SCOPES: { value: ChoreScope; label: string }[] = [
  { value: 'this', label: 'Only this one' },
  { value: 'following', label: 'This and following' },
  { value: 'all', label: 'All' },
];
const MESSAGES: Record<string, string> = {
  profile_required: 'Choose who it’s for, or Anyone.',
  up_for_grabs_takes_no_profiles: 'Anyone can’t be combined with named people.',
  unknown_profile: 'That person isn’t in the household.',
  daypart_required: 'Pick a part of the day.',
  bad_rrule: 'That repeat doesn’t work. Try another.',
  bad_date: 'Check the start date.',
  until_before_start: 'The end date is before the start date.',
  bad_time: 'That time isn’t valid.',
  date_required: 'Pick the day this change starts on.',
  not_scheduled: 'That day isn’t one this chore is scheduled for.',
};

/** The RRULE for a repeat choice (null = once). */
function ruleFor(repeat: Repeat, days: string[]): string | null {
  switch (repeat) {
    case 'once':
      return null;
    case 'daily':
      return 'FREQ=DAILY';
    case 'weekdays':
      return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly':
      return `FREQ=WEEKLY;BYDAY=${days.join(',')}`;
    case 'monthly':
      return 'FREQ=MONTHLY';
  }
}

/** The repeat choice and weekdays of a saved RRULE. */
function repeatOf(rrule: string | null): { repeat: Repeat; days: string[] } {
  if (!rrule) return { repeat: 'once', days: [] };
  if (/FREQ=MONTHLY/.test(rrule)) return { repeat: 'monthly', days: [] };
  if (/FREQ=DAILY/.test(rrule)) return { repeat: 'daily', days: [] };
  const days = /BYDAY=([A-Z,]+)/.exec(rrule)?.[1]?.split(',') ?? [];
  if (days.join(',') === 'MO,TU,WE,TH,FR') return { repeat: 'weekdays', days };
  return { repeat: 'weekly', days };
}

/** 'MO'..'SU' of a 'YYYY-MM-DD' day. */
const dayCodeOf = (day: string) => DAY_CODES[(new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7]!;
const inWeekOrder = (days: string[]) => DAY_CODES.filter((c) => days.includes(c));

export default function AddChoreSheet(props: SheetProps) {
  const date = typeof props.date === 'string' ? props.date : today();
  const choreId = typeof props.choreId === 'string' ? props.choreId : null;
  return choreId ? <EditChore id={choreId} date={date} close={props.close} /> : <ChoreForm date={date} close={props.close} />;
}

function EditChore({ id, date, close }: { id: string; date: string; close: () => void }) {
  const q = useQuery<{ chore: Chore }>(`/api/chores/${id}`, { poll: false });
  const chore = q.data.value?.chore;
  if (!chore) {
    return (
      <Sheet title="Edit" onClose={close} size="lg" phoneFull>
        {q.error.value ? <p class={styles.err} role="alert">Couldn’t load that chore.</p> : <Spinner />}
      </Sheet>
    );
  }
  return <ChoreForm chore={chore} date={date} close={close} />;
}

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class={styles.row}>
      <span class={styles.label}>{label}</span>
      <div class={styles.rowBody}>{children}</div>
    </div>
  );
}

function ChoreForm({ chore, date, close }: { chore?: Chore; date: string; close: () => void }) {
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const members = household.data.value?.members ?? [];
  const [adder, setAdder] = useWhoIsAdding();
  const saved = repeatOf(chore?.rrule ?? null);
  const startDay = chore?.start_date ?? date;

  const [type, setType] = useState<ChoreType>(chore?.type ?? 'chore');
  const [title, setTitle] = useState(chore?.title ?? '');
  const [emoji, setEmoji] = useState(chore?.emoji ?? '');
  const [anyone, setAnyone] = useState(chore?.up_for_grabs ?? false);
  const [who, setWho] = useState<string[]>(chore?.profile_ids ?? []);
  const [repeat, setRepeat] = useState<Repeat>(chore ? saved.repeat : type === 'routine' ? 'daily' : 'once');
  /** Once the repeat is chosen (or saved on the chore), switching kind leaves it alone. */
  const [repeatChosen, setRepeatChosen] = useState(!!chore);
  const [days, setDays] = useState<string[]>(saved.days.length ? saved.days : [dayCodeOf(startDay)]);
  const [daypart, setDaypart] = useState<Daypart>(chore?.daypart ?? 'morning');
  const [time, setTime] = useState(chore?.time ?? '');
  const [stars, setStars] = useState(chore?.stars ?? 1);
  const [start, setStart] = useState(startDay);
  const [until, setUntil] = useState(chore?.until_date ?? '');
  const [scope, setScope] = useState<ChoreScope>('all');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Editing a chore that repeats: the scope picker applies. */
  const series = !!chore?.rrule;
  const repeats = repeat !== 'once';

  const toggleWho = (id: string) => {
    setAnyone(false);
    setWho((w) => (w.includes(id) ? w.filter((x) => x !== id) : [...w, id]));
  };
  const toggleAnyone = () => {
    setWho([]);
    setAnyone((a) => !a);
  };
  /** Routines default to Daily until the user picks a repeat; switching back to Chore keeps whatever is set. */
  const chooseKind = (next: ChoreType) => {
    setType(next);
    if (next === 'routine' && !repeatChosen) setRepeat('daily');
  };
  const chooseRepeat = (next: Repeat) => {
    setRepeat(next);
    setRepeatChosen(true);
  };
  const toggleDay = (code: string) => setDays((d) => (d.includes(code) ? d.filter((x) => x !== code) : inWeekOrder([...d, code])));

  async function save() {
    const name = title.trim();
    if (!name) return setError('Give it a name.');
    if (!anyone && !who.length) return setError('Choose who it’s for, or Anyone.');
    if (repeat === 'weekly' && !days.length) return setError('Pick at least one day.');
    const rrule = ruleFor(repeat, inWeekOrder(days));
    const base: Omit<CreateChoreRequest, 'profile_ids' | 'up_for_grabs'> = {
      title: name,
      emoji: emoji.trim() || null,
      type,
      rrule,
      start_date: start,
      until_date: rrule && until ? until : null,
      time: type === 'chore' && time ? time : null,
      daypart: type === 'routine' ? daypart : null,
      stars,
      notes: chore?.notes ?? null,
    };
    setBusy(true);
    setError(null);
    try {
      if (chore) {
        const q = scope === 'all' ? `scope=all` : `scope=${scope}&date=${date}`;
        await api.patch<ChoreResponse>(`/api/chores/${chore.id}?${q}`, { ...base, up_for_grabs: anyone, profile_ids: anyone ? [] : who });
      } else if (anyone) {
        await api.post<ChoreResponse>('/api/chores', { ...base, up_for_grabs: true, added_by: adder });
      } else {
        await api.post<ChoreResponse>('/api/chores', { ...base, profile_ids: who, added_by: adder });
      }
      await Promise.all([...new Set([`/api/chores?date=${date}`, `/api/chores?date=${today()}`])].map(refresh));
      toast(chore ? 'Saved' : 'Added');
      close();
    } catch (err) {
      setError(MESSAGES[codeOf(err)] ?? 'Couldn’t save that. Try again.');
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={chore ? 'Edit' : 'New'}
      onClose={close}
      size="lg"
      phoneFull
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void save()} disabled={busy}>
            Save
          </Button>
        </>
      }
    >
      <div class={styles.body}>
        <Segmented label="Kind" options={KINDS} value={type} onChange={chooseKind} />

        <div class={styles.name}>
          <input
            class={styles.emoji}
            aria-label="Emoji"
            value={emoji}
            maxLength={8}
            placeholder={type === 'routine' ? '⭐' : '🧹'}
            onInput={(e) => setEmoji(e.currentTarget.value)}
          />
          <div class={styles.titleWrap}>
            <TextField
              class={styles.title}
              aria-label="Name"
              placeholder="What needs doing?"
              maxLength={120}
              value={title}
              autoFocus={!chore}
              onValue={setTitle}
            />
          </div>
        </div>

        <Row label="For">
          <div class={styles.chips}>
            {members.map((m) => (
              <Chip key={m.id} member={m} selected={who.includes(m.id)} onClick={() => toggleWho(m.id)}>
                {m.name}
              </Chip>
            ))}
            <Chip icon="house" selected={anyone} onClick={toggleAnyone}>
              Anyone
            </Chip>
          </div>
          <p class={styles.hint}>Each person gets their own copy to tick off. Anyone makes one shared copy.</p>
        </Row>

        <Row label="Repeats">
          <div class={styles.chips}>
            {REPEATS.map((r) => (
              <Chip key={r.value} selected={repeat === r.value} onClick={() => chooseRepeat(r.value)}>
                {r.label}
              </Chip>
            ))}
          </div>
          {repeat === 'weekly' ? (
            <div class={styles.days}>
              {DAY_CODES.map((code, i) => (
                <button
                  key={code}
                  type="button"
                  class={`${styles.day}${days.includes(code) ? ` ${styles.dayOn}` : ''}`}
                  aria-label={DAY_NAMES[i]}
                  aria-pressed={days.includes(code) ? 'true' : 'false'}
                  onClick={() => toggleDay(code)}
                >
                  {DAY_LETTERS[i]}
                </button>
              ))}
            </div>
          ) : null}
        </Row>

        {type === 'routine' ? (
          <Row label="Part of day">
            <div class={styles.chips}>
              {DAYPARTS.map((p) => (
                <Chip key={p.value} selected={daypart === p.value} onClick={() => setDaypart(p.value)}>
                  {p.icon} {p.label}
                </Chip>
              ))}
            </div>
          </Row>
        ) : (
          <Row label="Time">
            <TextField
              type="time"
              aria-label="Time"
              value={time}
              hint="Optional. Leave it empty for any time that day."
              onValue={setTime}
            />
          </Row>
        )}

        <Row label="Stars">
          <div class={styles.stars}>
            <Icon name="star" class={styles.starIcon} />
            <Stepper value={stars} onChange={setStars} min={0} max={100} label="Stars" />
            <span class={styles.hint}>Kids only · counts toward rewards</span>
          </div>
        </Row>

        <Row label="Starts">
          <TextField type="date" aria-label="Start date" value={start} onValue={setStart} />
        </Row>

        {repeats ? (
          <Row label="Ends">
            <TextField
              type="date"
              aria-label="End date"
              value={until}
              hint={until ? undefined : 'No end date'}
              onValue={setUntil}
            />
          </Row>
        ) : null}

        {series ? (
          <Row label="Apply to">
            <Segmented label="Apply to" options={SCOPES} value={scope} onChange={setScope} />
          </Row>
        ) : null}

        <WhoIsAddingRow value={adder} onChange={setAdder} />
        {error ? (
          <p class={styles.err} role="alert">
            {error}
          </p>
        ) : null}
        <p class={styles.hint}>Chores get an optional time instead of a part of day, and carry over when missed.</p>
      </div>
    </Sheet>
  );
}
