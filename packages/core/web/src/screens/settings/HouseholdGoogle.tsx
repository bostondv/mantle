// Household Google (adults; the primary member edits): the Google bindings the household runs on the primary's connection
// (household chores list, meals on the calendar, Drive backup) and the transfer of the primary role. The family calendar is
// under Calendars. Other adults see the same, read only, with a note on who manages it. Backups need Google: hidden when this
// server has no Google client (GoogleStatus.available is false).
import { useEffect, useState } from 'preact/hooks';
import type {
  BackupNowResponse, BackupRecord, ChoresSyncStatus, GoogleStatus, HouseholdResponse, MealType, MealsCalendarSettings, Member,
  PatchHouseholdRequest,
} from '@fd/shared';
import { Button, Card, Select, Skeleton, Toggle, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { refresh } from '../../data.ts';
import { ago } from '../../shell/format.ts';
import { EVENT_COLORS } from '../calendar/colors.ts';
import { failure, FAILED, HOUSEHOLD, reloadHousehold, STATUS, useTasklists, withCurrent } from './common.ts';
import { TransferSheet } from './sheets/TransferSheet.tsx';
import styles from './Settings.module.css';

const MEAL_LABEL: Record<MealType, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const MEAL_SLOTS: MealType[] = ['breakfast', 'lunch', 'dinner'];

export function HouseholdGoogle({
  household,
  me,
  primary,
  status,
  statusFailed,
}: {
  household: HouseholdResponse;
  me: Member;
  primary: string;
  status: GoogleStatus | undefined;
  statusFailed: boolean;
}) {
  const isPrimary = me.id === primary;
  const primaryName = household.members.find((m) => m.id === primary)?.name ?? 'the primary member';
  // the caller's Google is the household's when the caller is the primary
  const connected = status ? status.me.connected : statusFailed ? false : undefined;
  const householdUp = status ? status.household.connected : undefined;
  // no Google client on this server: nothing here can be connected, so no "disconnected" warning and no backups
  const googleHere = status?.available !== false;

  return (
    <section class={styles.section} id="household-google" aria-labelledby="household-google-title">
      <h2 class={styles.sectionTitle} id="household-google-title">
        Household Google
      </h2>
      {googleHere && status && !status.household.connected ? (
        <div class={styles.warn} role="alert">
          {isPrimary
            ? 'Google is disconnected for the household. The meals on the calendar, the chores list and backups are paused. Connect Google under Calendars.'
            : `Google is disconnected for the household. The meals on the calendar, the chores list and backups are paused until ${primaryName} connects Google.`}
        </div>
      ) : null}
      {isPrimary ? null : <p class={styles.managed}>Managed by {primaryName}. Only they can change these.</p>}
      <ChoresList household={household} canEdit={isPrimary} connected={connected} sync={status?.household.chores_sync} />
      {household.mealsCalendar && (connected || household.mockCalendar) ? (
        <MealsOnCalendar saved={household.mealsCalendar} canEdit={isPrimary} />
      ) : null}
      {googleHere ? <Backups status={status} householdUp={householdUp} isPrimary={isPrimary} /> : null}
      {isPrimary ? <TransferPrimary household={household} me={me} /> : null}
    </section>
  );
}

/** The household chores list (up-for-grabs chores mirror into it): a Google Tasks list on the primary's account. */
function ChoresList({
  household,
  canEdit,
  connected,
  sync,
}: {
  household: HouseholdResponse;
  canEdit: boolean;
  connected: boolean | undefined;
  sync: ChoresSyncStatus | undefined;
}) {
  const tasklists = useTasklists(canEdit ? connected : false);
  const [busy, setBusy] = useState(false);
  const current = household.choresList ?? '';
  const list = tasklists.data.value?.tasklists;

  async function choose(id: string) {
    setBusy(true);
    try {
      await api.patch(HOUSEHOLD, { chores_list: id || null } satisfies PatchHouseholdRequest);
      await reloadHousehold();
      toast('Chores list saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (!canEdit) {
    body = <p class={styles.saved}>{current ? <b>A Google Tasks list</b> : <b>Not synced</b>}</p>;
  } else if (connected === undefined) {
    body = <Skeleton height={48} radius={12} />;
  } else if (!connected) {
    body = <p class={styles.hint}>Connect Google under Calendars to sync household chores.</p>;
  } else if (!list) {
    body = tasklists.error.value ? <p class={styles.err}>Couldn’t load your Google Tasks lists. Try again later.</p> : <Skeleton height={48} radius={12} />;
  } else {
    body = (
      <Select
        label="Household chores in Google Tasks"
        value={current}
        disabled={busy}
        hint="Up-for-grabs chores appear in this list; ticking them in Google Tasks marks them done here."
        onValue={(v) => void choose(v)}
        options={withCurrent(current, { value: '', label: 'None (don’t sync)' }, list.map((t) => ({ value: t.id, label: t.title })))}
      />
    );
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Household chores list</h3>
      {body}
      {current && sync ? (
        <div class={styles.chores}>
          <p class={styles.hint}>{sync.last === null ? 'Not synced yet' : `Last synced ${ago(sync.last)}`}</p>
          {sync.error ? (
            <div class={styles.warn} role="alert">
              {sync.error}
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/** Planned meals on the family calendar: a switch, the meal slots that get an event, a colour. The primary sets them. */
function MealsOnCalendar({ saved, canEdit }: { saved: MealsCalendarSettings; canEdit: boolean }) {
  const [enabled, setEnabled] = useState(saved.enabled);
  const [slots, setSlots] = useState<MealType[]>(saved.slots);
  const [color, setColor] = useState(saved.color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // the saved values change when a write lands: follow them (a draft is replaced only then)
  useEffect(() => {
    setEnabled(saved.enabled);
    setSlots(saved.slots);
    setColor(saved.color);
  }, [saved.enabled, saved.slots.join(), saved.color]);

  const changed = enabled !== saved.enabled || color !== saved.color || slots.join() !== saved.slots.join();
  const valid = !enabled || slots.length > 0;

  const toggleSlot = (m: MealType, on: boolean) => setSlots(MEAL_SLOTS.filter((x) => (x === m ? on : slots.includes(x))));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.patch(HOUSEHOLD, {
        meals_to_calendar: enabled,
        meals_calendar_slots: slots,
        meals_color: color,
      } satisfies PatchHouseholdRequest);
      await reloadHousehold();
      toast('Meal calendar saved');
    } catch (err) {
      setError(failure(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Meals on the calendar</h3>
      <form
        class={styles.meals}
        onSubmit={(e) => {
          e.preventDefault();
          if (canEdit && changed && valid) void save();
        }}
      >
        <div class={styles.switchRow}>
          <div>
            <b>Add meals to the family calendar</b>
            <small>Each planned meal shows once on the family calendar, at its time (set under Household), in the colour below.</small>
          </div>
          <Toggle label="Add meals to the family calendar" checked={enabled} disabled={!canEdit} onChange={setEnabled} />
        </div>
        <fieldset class={styles.slots} disabled={!canEdit}>
          <legend>Meals that get an event</legend>
          {MEAL_SLOTS.map((m) => (
            <label class={styles.check} key={m}>
              <input type="checkbox" checked={slots.includes(m)} onChange={(e) => toggleSlot(m, e.currentTarget.checked)} />
              {MEAL_LABEL[m]}
            </label>
          ))}
        </fieldset>
        <div>
          <p class={styles.caption} id="meal-colour-label">
            Colour
          </p>
          <div class={styles.swatchGroup} role="radiogroup" aria-labelledby="meal-colour-label">
            {EVENT_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={color === c.id}
                aria-label={c.name}
                title={c.name}
                disabled={!canEdit}
                class={`${styles.swatch}${color === c.id ? ` ${styles.on}` : ''}`}
                style={{ background: c.hex }}
                onClick={() => setColor(c.id)}
              />
            ))}
          </div>
        </div>
        {canEdit ? (
          <div class={styles.actions}>
            {error ? <p class={styles.err} role="alert">{error}</p> : <span />}
            <Button type="submit" variant="primary" disabled={!changed || !valid || busy}>
              Save meal calendar
            </Button>
          </div>
        ) : null}
      </form>
    </Card>
  );
}

/** Drive backup: the last one, and "Back up now" for the primary (once per 10 minutes, the Worker's rule). */
function Backups({ status, householdUp, isPrimary }: { status: GoogleStatus | undefined; householdUp: boolean | undefined; isPrimary: boolean }) {
  const [backing, setBacking] = useState(false);
  const last: BackupRecord | null = status?.household.last_backup ?? null;

  const backUp = async () => {
    setBacking(true);
    try {
      await api.post<BackupNowResponse>('/api/google/backup');
      toast('Backup saved to Drive');
    } catch (err) {
      toast(err instanceof ApiError ? failure(err) : FAILED, { kind: 'error' });
    } finally {
      setBacking(false);
      void refresh(STATUS);
    }
  };

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Backups</h3>
      {status && householdUp !== undefined ? (
        <div class={styles.backupRow}>
          <div>
            <b>Nightly backup to Drive</b>
            <small>{householdUp ? backupLine(last) : 'Off until the primary member connects Google.'}</small>
          </div>
          {householdUp && isPrimary ? (
            <Button size="sm" disabled={backing} onClick={() => void backUp()}>
              {backing ? 'Backing up…' : 'Back up now'}
            </Button>
          ) : null}
        </div>
      ) : (
        <div class={styles.skel}>
          <Skeleton height={44} radius={12} />
        </div>
      )}
    </Card>
  );
}

function backupLine(b: BackupRecord | null): string {
  if (!b) return 'No backup yet. The first one runs tonight.';
  if (!b.ok) return `Last backup failed ${ago(b.at)}`;
  const kept = b.files === undefined ? '' : ` · ${b.files} ${b.files === 1 ? 'file' : 'files'} in Drive`;
  return `Last backup ${ago(b.at)}${kept}`;
}

/** Hands the primary role to another adult (a confirm sheet; the Worker checks the new primary can sign in). */
function TransferPrimary({ household, me }: { household: HouseholdResponse; me: Member }) {
  const [open, setOpen] = useState(false);
  const adults = household.members.filter((m) => m.id !== me.id && !m.kid && !!m.email);
  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Primary member</h3>
      <p>
        The primary member’s Google runs the family calendar, meals on it, the chores list and the backup. Hand it to another adult
        who can sign in.
      </p>
      <div class={styles.actions}>
        <span />
        <Button variant="secondary" disabled={adults.length === 0} onClick={() => setOpen(true)}>
          Transfer the primary role
        </Button>
      </div>
      {open ? <TransferSheet adults={adults} current={me} close={() => setOpen(false)} /> : null}
    </Card>
  );
}

