// Household (adults): the members (add, edit, archive), the family details (name, time zone, weather place), the grocery
// list (one of the app's lists), the meal times and the recent changes. Any adult can edit all of it.
import { useEffect, useState } from 'preact/hooks';
import type { GeocodeResult, GoogleCalendarsResponse, HouseholdLogEntry, HouseholdLogResponse, HouseholdResponse, ListsResponse, Member, MealType, PatchHouseholdRequest } from '@fd/shared';
import { Avatar, Button, ButtonSpinner, Card, EmptyState, Icon, Select, Skeleton, TextField, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { useQuery } from '../../data.ts';
import { ago } from '../../shell/format.ts';
import { AddMemberSheet, ArchiveMemberSheet, EditMemberSheet } from './sheets/MemberSheets.tsx';
import { Invites } from './Invites.tsx';
import { calendarName, calendarsOf, failure, HOUSEHOLD, LISTS, LOG, reloadHousehold, useGoogleQuery, ZONES } from './common.ts';
import styles from './Settings.module.css';

const MEAL_LABEL: Record<MealType, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const MEAL_SLOTS: MealType[] = ['breakfast', 'lunch', 'dinner'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The household section. `me` is the signed-in adult; `primary` is the primary member's id; `connected` is the caller's Google. */
export function Household({ household, me, primary, connected }: { household: HouseholdResponse; me: Member; primary: string; connected: boolean | undefined }) {
  const [editing, setEditing] = useState<Member | null>(null);
  const [archiving, setArchiving] = useState<Member | null>(null);
  const [adding, setAdding] = useState(false);
  const isPrimary = me.id === primary;
  // a kid's calendar is read through the primary's connection (?member=primary): only the primary sees that list
  const primaryCalendars = useGoogleQuery<GoogleCalendarsResponse>(calendarsOf(primary), isPrimary ? connected : false);

  return (
    <section class={styles.section} id="household" aria-labelledby="household-title">
      <h2 class={styles.sectionTitle} id="household-title">
        Household
      </h2>
      <Card as="section" class={styles.card}>
        <h3 class={styles.groupTitle}>
          Members <small>{household.members.length} in the family</small>
        </h3>
        <p>Members tie together colours, chore columns, stars and “added by”. Anyone who can sign in can change them.</p>
        {household.members.map((m) => (
          <MemberRow
            key={m.id}
            member={m}
            isSelf={m.id === me.id}
            calendarLabel={m.calendar ? calendarName(m.calendar, m.kid && isPrimary ? primaryCalendars.data.value?.calendars : undefined) : null}
            onEdit={() => setEditing(m)}
          />
        ))}
        <Button variant="primary" icon="plus" block class={styles.add} onClick={() => setAdding(true)}>
          Add a person
        </Button>
        {editing ? (
          <EditMemberSheet
            member={editing}
            isSelf={editing.id === me.id}
            isPrimary={isPrimary}
            primaryId={primary}
            connected={connected}
            calendars={primaryCalendars}
            close={() => setEditing(null)}
            onSaved={() => void reloadHousehold()}
            onArchive={() => {
              setArchiving(editing);
              setEditing(null);
            }}
          />
        ) : null}
        {archiving ? <ArchiveMemberSheet member={archiving} isSelf={archiving.id === me.id} close={() => setArchiving(null)} onDone={() => void reloadHousehold()} /> : null}
        {adding ? <AddMemberSheet used={household.members.map((m) => m.color)} close={() => setAdding(false)} onSaved={() => void reloadHousehold()} /> : null}
      </Card>
      <Invites household={household} />

      <FamilyDetails household={household} />
      <GroceryList household={household} />
      <MealTimes household={household} />
      <RecentChanges names={new Map(household.members.map((m) => [m.id, m.name]))} />
    </section>
  );
}

/** '1984-10-20' -> 'Oct 20' (the year is on the calendar as their age). */
const birthdayShort = (iso: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));

function MemberRow({ member: m, isSelf, calendarLabel, onEdit }: { member: Member; isSelf: boolean; calendarLabel: string | null; onEdit: () => void }) {
  return (
    <div class={styles.m}>
      <Avatar member={m} />
      <div>
        <b>
          {m.name}
          {isSelf ? <span class={styles.this}>You</span> : null}
        </b>
        <small>
          {m.email ? (
            <span>
              <Icon name="mail" />
              {m.email}
            </span>
          ) : null}
          {m.birthday ? (
            <span>
              <Icon name="cake" />
              {birthdayShort(m.birthday)}
            </span>
          ) : null}
          <span>
            <Icon name="calendar" />
            {m.calendar ? <span class={styles.calName}>{calendarLabel}</span> : 'No calendar'}
          </span>
          {m.stars ? (
            <span>
              <Icon name="star" />
              Stars on
            </span>
          ) : null}
        </small>
      </div>
      <div class={styles.end}>
        <span class={`${styles.tag} ${m.email ? styles.in : styles.kid}`}>{m.email ? 'Signs in' : m.kid ? 'Profile only' : 'No sign-in'}</span>
        <Button size="sm" onClick={onEdit}>
          Edit
        </Button>
      </div>
    </div>
  );
}

/** The family's name and time zone, and the weather place. Any adult. */
function FamilyDetails({ household }: { household: HouseholdResponse }) {
  const [name, setName] = useState(household.name);
  const [timezone, setTimezone] = useState(household.timezone);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(household.name);
    setTimezone(household.timezone);
  }, [household.name, household.timezone]);
  const nextName = name.trim();
  const changed = (!!nextName && nextName !== household.name) || timezone !== household.timezone;

  async function save() {
    const body: PatchHouseholdRequest = {};
    if (nextName && nextName !== household.name) body.name = nextName;
    if (timezone !== household.timezone) body.timezone = timezone;
    setBusy(true);
    try {
      await api.patch(HOUSEHOLD, body);
      await reloadHousehold();
      toast('Family details saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Family details</h3>
      <p>The family’s name, the time zone its times are in, and the place its weather is for.</p>
      <form
        class={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !busy) void save();
        }}
      >
        <TextField label="Family name" value={name} maxLength={60} onValue={setName} />
        <Select
          label="Time zone"
          value={timezone}
          onValue={setTimezone}
          options={(ZONES.includes(timezone) ? ZONES : [timezone, ...ZONES]).map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))}
        />
        <div class={styles.actions}>
          <span />
          <Button type="submit" variant="primary" disabled={!changed} loading={busy}>
            Save family details
          </Button>
        </div>
      </form>
      <PlaceField household={household} />
    </Card>
  );
}

/**
 * The weather place: one search field. Three letters or more, after a 400 ms pause, lists matching addresses (through the
 * Worker, which asks OpenStreetMap). Picking a result saves it at once; the saved name shows above the field.
 */
function PlaceField({ household }: { household: HouseholdResponse }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ q: string; rows: GeocodeResult[] } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const term = text.trim();

  useEffect(() => {
    if (term.length < 3) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const rows = await api.getData<GeocodeResult[]>(`/api/geocode?q=${encodeURIComponent(term)}`);
        if (!live) return;
        setFound({ q: term, rows });
        setFailedFor(null);
      } catch {
        if (live) setFailedFor(term);
      }
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term]);

  const choose = async (r: GeocodeResult) => {
    setSaving(`${r.lat},${r.lon}`);
    try {
      await api.patch(HOUSEHOLD, { location: { name: r.name, lat: r.lat, lon: r.lon } } satisfies PatchHouseholdRequest);
      setText('');
      await reloadHousehold();
      toast(`Weather place set to ${r.name}`);
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setSaving(null);
    }
  };

  const matches = found?.q === term ? found.rows : null;
  const error = failedFor === term ? 'Couldn’t search addresses. Check your connection and try again.' : undefined;
  let hint = 'Pick a result to save it.';
  if (term.length < 3) hint = 'Type at least three letters, then pick a result.';
  else if (!error && matches === null) hint = 'Searching…';
  else if (matches && matches.length === 0) hint = 'No matches. Try a city and province.';

  return (
    <div class={styles.place}>
      <p class={styles.saved}>
        Weather for <b>{household.location.name}</b>
      </p>
      <TextField
        label="Address or city"
        value={text}
        maxLength={120}
        autoComplete="off"
        placeholder="Start typing, e.g. Kingston, Ontario"
        hint={hint}
        error={error}
        onValue={setText}
      />
      {matches && matches.length ? (
        <ul class={styles.suggest} aria-label="Matching places">
          {matches.map((r) => {
            const key = `${r.lat},${r.lon}`;
            const busy = saving === key;
            return (
              <li key={key}>
                <button type="button" class={busy ? 'fd-loading' : undefined} disabled={saving !== null} aria-busy={busy || undefined} onClick={() => void choose(r)}>
                  {r.name}
                  {busy ? <ButtonSpinner /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** The grocery list: one of the app's own lists (lists/, not Google Tasks). Ingredients from meals are added to it. */
function GroceryList({ household }: { household: HouseholdResponse }) {
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const [busy, setBusy] = useState(false);
  const current = household.groceryList;
  const rows = lists.data.value?.lists ?? [];

  async function choose(id: string) {
    setBusy(true);
    try {
      await api.patch(HOUSEHOLD, { grocery_list: id || null } satisfies PatchHouseholdRequest);
      await reloadHousehold();
      toast('Grocery list saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (!lists.data.value) {
    body = lists.error.value ? <p class={styles.err}>Couldn’t load your lists. Try again later.</p> : <Skeleton height={48} radius={12} />;
  } else {
    body = (
      <Select
        label="Grocery list"
        value={current}
        disabled={busy}
        hint="One of your lists in Lists. Ingredients from meals are added to it."
        onValue={(v) => void choose(v)}
        options={current ? rows.map((l) => ({ value: l.id, label: l.title })) : [{ value: '', label: 'Choose a list' }, ...rows.map((l) => ({ value: l.id, label: l.title }))]}
      />
    );
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Grocery list</h3>
      {body}
    </Card>
  );
}

/** The time of each meal, which the planned meals use on the family calendar. Any adult sets them. */
function MealTimes({ household }: { household: HouseholdResponse }) {
  const saved = household.mealsCalendar?.times ?? { breakfast: '08:00', lunch: '12:00', dinner: '18:00' };
  const [times, setTimes] = useState(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setTimes(saved), [saved.breakfast, saved.lunch, saved.dinner]);
  const changed = MEAL_SLOTS.some((m) => times[m] !== saved[m]);
  const valid = MEAL_SLOTS.every((m) => TIME.test(times[m]));

  async function save() {
    setBusy(true);
    try {
      await api.patch(HOUSEHOLD, { meal_times: times } satisfies PatchHouseholdRequest);
      await reloadHousehold();
      toast('Meal times saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Meal times</h3>
      <p>When each meal happens. The planned meals on the family calendar use these.</p>
      <form
        class={styles.times}
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && valid && !busy) void save();
        }}
      >
        {MEAL_SLOTS.map((m) => (
          <label class={styles.time} key={m}>
            <span>{MEAL_LABEL[m]}</span>
            <input type="time" value={times[m]} onChange={(e) => setTimes({ ...times, [m]: e.currentTarget.value })} />
          </label>
        ))}
        <Button type="submit" variant="primary" disabled={!changed || !valid} loading={busy}>
          Save meal times
        </Button>
      </form>
    </Card>
  );
}

const FIELD: Record<string, string> = {
  name: 'name',
  timezone: 'time zone',
  location: 'weather place',
  calendar: 'calendar',
  grocery_list: 'grocery list',
  chores_list: 'chores list',
  meals_to_calendar: 'meal calendar',
  meals_calendar_slots: 'meal calendar slots',
  meal_times: 'meal times',
  meals_color: 'meal colour',
  color: 'colour',
  kid: 'kid or adult',
  email: 'email',
  stars: 'stars',
};

/** One line per change: what it was, who made it, when. Never an email address (the Worker does not log them). */
function describe(e: HouseholdLogEntry, names: Map<string, string>): string {
  const d = (e.detail ?? {}) as Record<string, unknown>;
  const changed = Object.keys((d.changes as Record<string, unknown> | undefined) ?? {}).map((k) => FIELD[k] ?? k).join(', ');
  switch (e.action) {
    case 'settings.update':
      return `Changed the family ${changed}`;
    case 'member.add':
      return `Added ${String(d.name)}`;
    case 'member.update':
      return `Changed ${names.get(String(d.id)) ?? String(d.id)}: ${changed}`;
    case 'member.archive':
      return `Archived ${String(d.name)}`;
    case 'primary.transfer':
      return `Made ${names.get(String(d.to)) ?? String(d.to)} the primary member`;
    case 'import':
      return 'Loaded the household file';
    default:
      return e.action;
  }
}

function RecentChanges({ names }: { names: Map<string, string> }) {
  const q = useQuery<HouseholdLogResponse>(LOG, { poll: false });
  const entries = q.data.value?.entries;
  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Recent changes</h3>
      <p>Who changed the household, and when.</p>
      {entries ? (
        entries.length ? (
          entries.map((e) => (
            <div class={styles.log} key={e.id}>
              <span>{describe(e, names)}</span>
              <small>
                {e.by === 'import' ? 'Import' : (names.get(e.by) ?? e.by)} · {ago(e.at)}
              </small>
            </div>
          ))
        ) : (
          <p class={styles.cfg}>Nothing has changed yet.</p>
        )
      ) : q.error.value ? (
        <EmptyState class={styles.err} icon="list" title="Couldn’t load the changes" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <Skeleton height={44} radius={12} />
      )}
    </Card>
  );
}
