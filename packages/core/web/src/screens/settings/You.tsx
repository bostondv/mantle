// You (adults): the profile, the app lists you sync to your Google Tasks, "My chores to my Tasks", this device's name and leaving
// the household. Your Google account and calendar are under Calendars. Every write is the signed-in adult's own (the Worker checks it).
import { useEffect, useState } from 'preact/hooks';
import type { BindListRequest, ChoreMirrorInfo, GoogleStatus, GoogleTaskListsResponse, ListsResponse, Member, MyListSync, MySyncsResponse, PatchMemberRequest } from '@fd/shared';
import { Avatar, Button, Card, EmptyState, Select, Skeleton, TextField, Toggle, confirmSheet, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { refresh, useQuery, type Query } from '../../data.ts';
import { deviceSettings, loadDeviceSettings, saveDeviceSettings } from '../../device/settings.ts';
import { ago } from '../../shell/format.ts';
import { COLOURS } from './sheets/MemberSheets.tsx';
import { DEVICES, failure, LISTS, MY_SYNCS, reloadHousehold, TASKLISTS, useTasklists, withCurrent } from './common.ts';
import { NameField } from './Frame.tsx';
import { ImportShortcut } from './ImportShortcut.tsx';
import styles from './Settings.module.css';

/** The adult's own part of Settings. `status` is undefined while the Google status loads; `statusFailed` when it did not load. */
export function You({
  me,
  primary,
  householdName,
  status,
  statusFailed,
}: {
  me: Member;
  primary: string;
  householdName: string;
  status: GoogleStatus | undefined;
  statusFailed: boolean;
}) {
  const connected = status ? status.me.connected : statusFailed ? false : undefined;
  const tasklists = useTasklists(connected);
  useEffect(() => {
    loadDeviceSettings().catch(() => {
      /* the device name shows the name the Worker has */
    });
  }, []);

  return (
    <section class={styles.section} id="you" aria-labelledby="you-title">
      <h2 class={styles.sectionTitle} id="you-title">
        You
      </h2>
      <Profile me={me} />
      <MyTasks connected={connected} tasklists={tasklists} />
      <ImportShortcut />
      <ThisDevice />
      <LeaveHousehold isPrimary={me.id === primary} householdName={householdName} />
    </section>
  );
}

/** Name and colour, the same as the person's chip everywhere. */
function Profile({ me }: { me: Member }) {
  const [name, setName] = useState(me.name);
  const [color, setColor] = useState(me.color);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(me.name);
    setColor(me.color);
  }, [me.name, me.color]);
  const next = name.trim();
  const changed = (!!next && next !== me.name) || color !== me.color;

  async function save() {
    const body: PatchMemberRequest = {};
    if (next && next !== me.name) body.name = next;
    if (color !== me.color) body.color = color;
    setBusy(true);
    try {
      await api.patch(`/api/household/members/${me.id}`, body);
      await reloadHousehold();
      toast('Profile saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Profile</h3>
      <div class={styles.profile}>
        <Avatar member={{ ...me, name: next || me.name, color }} />
        <form
          class={styles.profileForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (changed && !busy) void save();
          }}
        >
          <TextField label="Your name" value={name} maxLength={40} onValue={setName} />
          <div class={styles.field}>
            <span class={styles.label}>Colour</span>
            <div class={styles.swatches} role="group" aria-label="Colour">
              {COLOURS.map(([hex, label]) => (
                <button
                  type="button"
                  key={hex}
                  class={`${styles.swatch}${hex === color ? ` ${styles.on}` : ''}`}
                  style={{ background: hex }}
                  title={label}
                  aria-label={label}
                  aria-pressed={hex === color}
                  onClick={() => setColor(hex)}
                />
              ))}
            </div>
          </div>
          <div class={styles.actions}>
            <span />
            <Button type="submit" variant="primary" disabled={!changed} loading={busy}>
              Save profile
            </Button>
          </div>
        </form>
      </div>
    </Card>
  );
}

/** The lists you sync (every app list, on or off) and "My chores to my Tasks". One query feeds both. */
function MyTasks({ connected, tasklists }: { connected: boolean | undefined; tasklists: Query<GoogleTaskListsResponse | undefined> }) {
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const mine = useQuery<MySyncsResponse>(MY_SYNCS, { poll: false });
  const data = lists.data.value;
  const syncs = mine.data.value;

  return (
    <>
      <Card as="section" class={styles.card}>
        <h3 class={styles.groupTitle}>Lists you sync</h3>
        <p>A list you turn on mirrors both ways into a Google Tasks list you choose. Turning it off keeps the Google list.</p>
        {data && syncs ? (
          data.lists.length ? (
            data.lists.map((l) => (
              <SyncRow
                key={l.id}
                title={l.title}
                emoji={l.emoji}
                target={syncs.lists.find((s) => s.list_id === l.id) ?? null}
                listId={l.id}
                connected={connected}
                tasklists={tasklists}
              />
            ))
          ) : (
            <p class={styles.hint}>No lists yet. Make one in Lists.</p>
          )
        ) : lists.error.value || mine.error.value ? (
          <EmptyState class={styles.err} icon="list" title="Couldn’t load your lists" action={<Button size="sm" onClick={() => void Promise.all([lists.refresh(), mine.refresh()])}>Try again</Button>}>
            Check your connection and try again.
          </EmptyState>
        ) : (
          <div class={styles.skel}>
            <Skeleton height={44} radius={12} />
          </div>
        )}
      </Card>

      <Card as="section" class={styles.card}>
        <h3 class={styles.groupTitle}>My chores to my Tasks</h3>
        <p>Your chores show in the Tasks list you pick; ticking one there marks it done here.</p>
        {syncs ? (
          <ChoreRow mirror={syncs.chores} connected={connected} tasklists={tasklists} />
        ) : (
          <div class={styles.skel}>
            <Skeleton height={44} radius={12} />
          </div>
        )}
      </Card>
    </>
  );
}

/** One list's sync: a switch, the Tasks list it mirrors into, and the state of its last pass. */
function SyncRow({
  title,
  emoji,
  target,
  listId,
  connected,
  tasklists,
}: {
  title: string;
  emoji: string | null;
  target: MyListSync | null;
  listId: string;
  connected: boolean | undefined;
  tasklists: Query<GoogleTaskListsResponse | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false); // switched on, no Google list picked yet

  async function bind(body: BindListRequest) {
    setBusy(true);
    try {
      await api.put(`/api/lists/${listId}/syncs/me`, body);
      toast(`${title} is syncing`);
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      await Promise.all([refresh(MY_SYNCS), refresh(TASKLISTS)]);
      setChoosing(false);
      setBusy(false);
    }
  }

  async function unbind() {
    setBusy(true);
    try {
      if (target) await api.del(`/api/lists/${listId}/syncs/me`);
      toast(`${title} stopped syncing`);
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      await refresh(MY_SYNCS);
      setChoosing(false);
      setBusy(false);
    }
  }

  return (
    <div class={styles.syncRow}>
      <div class={styles.syncHead}>
        <b>
          {emoji ? `${emoji} ` : ''}
          {title}
        </b>
        <Toggle label={`Sync ${title} to Google Tasks`} checked={!!target || choosing} disabled={busy} onChange={(on) => (on ? setChoosing(true) : void unbind())} />
      </div>
      {target || choosing ? (
        <>
          <TasksPicker
            label={`Google Tasks list for ${title}`}
            value={target?.google_list_id ?? ''}
            disabled={busy}
            connected={connected}
            tasklists={tasklists}
            onValue={(id) => void bind(toBind(id))}
          />
          {target ? <SyncState status={target.status} error={target.error} last={target.last_pulled_at} /> : null}
        </>
      ) : null}
    </div>
  );
}

/** "My chores to my Tasks": the switch, the list and the state of the mirror. */
function ChoreRow({ mirror, connected, tasklists }: { mirror: ChoreMirrorInfo | null; connected: boolean | undefined; tasklists: Query<GoogleTaskListsResponse | undefined> }) {
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);

  async function bind(body: BindListRequest) {
    setBusy(true);
    try {
      await api.put('/api/me/chore-mirror', body);
      toast('My chores are syncing');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      await Promise.all([refresh(MY_SYNCS), refresh(TASKLISTS)]);
      setBusy(false);
    }
  }

  async function unbind() {
    setBusy(true);
    try {
      if (mirror) await api.del('/api/me/chore-mirror');
      toast('My chores stopped syncing');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setChoosing(false);
      await refresh(MY_SYNCS);
      setBusy(false);
    }
  }

  return (
    <div class={styles.syncRow}>
      <div class={styles.syncHead}>
        <b>Sync my chores</b>
        <Toggle label="Sync my chores to Google Tasks" checked={!!mirror || choosing} disabled={busy} onChange={(on) => (on ? setChoosing(true) : void unbind())} />
      </div>
      {mirror || choosing ? (
        <>
          <TasksPicker
            label="Google Tasks list for my chores"
            value={mirror?.google_list_id ?? ''}
            disabled={busy}
            connected={connected}
            tasklists={tasklists}
            onValue={(id) => void bind(toBind(id))}
          />
          {mirror ? <SyncState status={mirror.status} error={mirror.error} last={mirror.last_pulled_at} /> : null}
        </>
      ) : null}
    </div>
  );
}

/** The picker's "Create new list" value. */
export const NEW_LIST = '__new';
export const toBind = (id: string): BindListRequest => (id === NEW_LIST ? { create: true } : { google_list_id: id });

/** A Google Tasks list picker: nothing chosen at first, then "Create new list" or one of the connected account's lists. */
export function TasksPicker({
  label,
  value,
  disabled,
  connected,
  tasklists,
  onValue,
}: {
  label: string;
  value: string;
  disabled: boolean;
  connected: boolean | undefined;
  tasklists: Query<GoogleTaskListsResponse | undefined>;
  onValue: (id: string) => void;
}) {
  if (connected === undefined) return <Skeleton height={48} radius={12} />;
  const rows = tasklists.data.value?.tasklists.map((t) => ({ value: t.id, label: t.title })) ?? [];
  return (
    <Select
      aria-label={label}
      value={value}
      disabled={disabled}
      hint={connected ? undefined : 'Connect Google under Calendars to pick an existing list.'}
      onValue={(id) => id && onValue(id)}
      options={withCurrent(value, value ? null : { value: '', label: 'Choose a list…' }, [{ value: NEW_LIST, label: 'Create new list' }, ...rows])}
    />
  );
}

function SyncState({ status, error, last }: { status: 'active' | 'paused' | 'error'; error: string | null; last: number | null }) {
  if (status === 'error' || status === 'paused') {
    return (
      <div class={styles.warn} role="alert">
        {error ?? (status === 'paused' ? 'Paused' : 'Stopped')}
      </div>
    );
  }
  return <p class={styles.hint}>{last === null ? 'Not synced yet' : `Last synced ${ago(last)}`}</p>;
}

/** This device's name (the name in Devices on every other screen). */
function ThisDevice() {
  const settings = deviceSettings.value;
  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>This device</h3>
      <p>The name this phone or laptop shows as in Devices.</p>
      {settings ? (
        <NameField
          name={settings.name}
          onSave={(name) =>
            void saveDeviceSettings({ name }).then(
              () => {
                toast('Device renamed');
                // the Devices list on this page shows the name too
                void refresh(DEVICES);
              },
              () => toast('Couldn’t rename this device', { kind: 'error' }),
            )
          }
        />
      ) : (
        <Skeleton height={44} radius={12} />
      )}
    </Card>
  );
}

/** Leaving the household: you are signed out here and archived as a member; nothing is deleted. The primary member hands the role over first. */
function LeaveHousehold({ isPrimary, householdName }: { isPrimary: boolean; householdName: string }) {
  const [busy, setBusy] = useState(false);

  async function leave() {
    const ok = await confirmSheet({
      title: `Leave ${householdName}?`,
      body: 'You are signed out here and can’t see the family’s calendar, lists or chores until someone invites you back. Nothing is deleted.',
      confirmLabel: 'Leave',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.post('/api/household/leave');
      location.href = '/signin';
    } catch (err) {
      toast(failure(err), { kind: 'error' });
      setBusy(false);
    }
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>Leave the household</h3>
      <p>
        {isPrimary
          ? 'You are the primary member. Hand the primary role to another adult under Household Google, then you can leave.'
          : 'Use this only when you no longer belong to this family.'}
      </p>
      <div class={styles.actions}>
        <span />
        <Button variant="danger" disabled={isPrimary} loading={busy} onClick={() => void leave()}>
          Leave household
        </Button>
      </div>
    </Card>
  );
}
