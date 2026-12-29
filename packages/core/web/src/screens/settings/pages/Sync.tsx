// Sync: everything that goes to or comes from somewhere else. The connected accounts, what is yours (your calendar, lists and chores), what
// is the family's (it runs through the primary member's account, and only they change it) and the read-only calendar links.
import { useState } from 'preact/hooks';
import type { CalendarSubscription, CalendarSubscriptionsResponse, HouseholdResponse, ListsResponse, MySyncsResponse } from '@fd/shared';
import { Button, IconButton, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { refresh, refreshPrefix, useQuery } from '../../../data.ts';
import { ago } from '../../../shell/format.ts';
import {
  calendarChoices, calendarName, failure, linkProblem, LISTS, MY_SYNCS, NEW_LIST_CHOICE, places, saveHousehold, saveMember, saveSync, STATUS, SUBSCRIPTIONS,
  taskChoices, toBind, useCalendars, useTasklists,
} from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, FailedRow, Group, LinkRow, LoadingRows, Nothing, Row, SelectRow, Value, Warning } from '../rows.tsx';
import rows from '../rows.module.css';
import { CalendarLinkSheet } from '../sheets/CalendarLinkSheet.tsx';

export default function Sync({ household, me: adult, isPrimary, primaryName, status, statusFailed, connected, canSync }: PageProps) {
  const me = adult!; // an adult's page: a frame never gets it
  const calendars = useCalendars(connected);
  const tasklists = useTasklists(connected);
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const mine = useQuery<MySyncsResponse>(MY_SYNCS, { poll: false });
  const google = status?.available !== false;
  const syncs = mine.data.value;
  const total = lists.data.value?.lists.length;
  const chores = syncs?.chores ?? null;
  const familyOff = google && !!status && !status.household.connected;
  const calendarRows = calendarChoices(calendars.data.value);
  const taskRows = taskChoices(tasklists.data.value);
  const named = (id: string) => calendarName(id, calendars.data.value?.calendars);
  const choresError = status?.household.chores_sync.error;
  const calendarsFailed = !!connected && !!calendars.error.value && !calendars.data.value;

  const choreSub = chores ? (
    chores.status === 'active' ? (
      chores.last_pulled_at === null ? 'Not synced yet' : `Last synced ${ago(chores.last_pulled_at)}`
    ) : (
      <span class={rows.bad}>{chores.error ?? 'Paused'}</span>
    )
  ) : (
    'Ticking one there marks it done here'
  );

  return (
    <>
      {status?.me.needs_reconnect ? <Warning>Google asked for a new sign-in. Connect it again to keep your calendars in sync.</Warning> : null}
      {familyOff && !status?.me.needs_reconnect ? (
        <Warning>
          {isPrimary
            ? 'The family’s sync is paused: meals on the calendar, shared chores and backups. Connect Google to start it again.'
            : `The family’s sync is paused until ${primaryName} connects Google.`}
        </Warning>
      ) : null}
      <Group title="Accounts">
        {statusFailed ? (
          <FailedRow what="your accounts" retry={() => void refresh(STATUS)} />
        ) : google ? (
          <LinkRow
            href="/settings/sync/google"
            lead="calendar"
            title="Google"
            sub={status?.me.connected ? status.me.email : 'Calendars, lists and chores'}
            value={status ? (status.me.connected ? 'Connected' : 'Not connected') : undefined}
          />
        ) : (
          <Row lead="calendar" title="Google" sub="This server isn’t set up for Google accounts." />
        )}
      </Group>

      <Group title="Yours" note={connected === false && !canSync && google ? 'Connect Google to choose where these sync.' : undefined}>
        {connected === undefined ? (
          <LoadingRows n={1} />
        ) : calendarsFailed ? (
          <FailedRow what="your calendars" retry={() => void calendars.refresh()} />
        ) : (
          <SelectRow
            title="Your calendar"
            sub="Shows on the family calendar"
            value={me.calendar ?? ''}
            disabled={!connected}
            options={places(me.calendar ?? '', connected ? 'Don’t sync' : 'Not synced', calendarRows, me.calendar ? named(me.calendar) : '')}
            onValue={(v) => void saveMember(me.id, { calendar: v || null, calendar_owner: me.id } as Parameters<typeof saveMember>[1], v ? 'Calendar saved' : 'Your calendar stopped syncing')}
          />
        )}
        <LinkRow
          href="/settings/sync/lists"
          title="Lists"
          sub="Both ways with Google Tasks"
          value={syncs && total !== undefined ? (syncs.lists.length ? `${syncs.lists.length} of ${total}` : 'None') : undefined}
        />
        {syncs ? (
          <SelectRow
            title="My chores"
            sub={choreSub}
            value={chores?.google_list_id ?? ''}
            disabled={!canSync}
            options={places(chores?.google_list_id ?? '', canSync ? 'Don’t sync' : 'Not synced', [NEW_LIST_CHOICE, ...taskRows], 'A Google list')}
            onValue={(v) =>
              void saveSync(
                (s) => ({ ...s, chores: v ? { member_id: me.id, google_list_id: v, status: 'active', error: null, last_pulled_at: null } : null }),
                () => (v ? api.put('/api/me/chore-mirror', toBind(v)) : api.del('/api/me/chore-mirror')),
                v ? 'My chores are syncing' : 'My chores stopped syncing',
              )
            }
          />
        ) : mine.error.value ? (
          <FailedRow what="your syncs" retry={() => void mine.refresh()} />
        ) : (
          <LoadingRows n={1} />
        )}
      </Group>

      <Group title="Family" note={isPrimary ? 'Runs through your account. Other adults see this read only.' : `Runs through ${primaryName}’s account. Only they can change it.`}>
        {isPrimary && connected === undefined ? (
          <LoadingRows n={2} />
        ) : isPrimary && connected ? (
          <>
            <SelectRow
              title="Family calendar"
              sub="Where the family’s events are kept"
              value={household.calendar ?? ''}
              disabled={calendarsFailed}
              options={places(household.calendar ?? '', 'Primary calendar', calendarRows, household.calendar ? named(household.calendar) : '')}
              onValue={(v) => void saveHousehold({ calendar: v || null }, { calendar: v || undefined }, 'Family calendar saved')}
            />
            <SelectRow
              title="Up-for-grabs chores"
              sub={household.choresList && choresError ? <span class={rows.bad}>{choresError}</span> : 'Anyone can tick them in Google Tasks'}
              value={household.choresList ?? ''}
              options={places(household.choresList ?? '', 'Don’t sync', taskRows, 'A Google list')}
              onValue={(v) => void saveHousehold({ chores_list: v || null }, { choresList: v || null }, v ? 'Chores list saved' : 'Shared chores stopped syncing')}
            />
          </>
        ) : (
          <>
            <Row title="Family calendar" sub="Everyone can add events">
              <Value>{status?.household.connected ? (household.calendar ? named(household.calendar) : 'Primary calendar') : 'Built in'}</Value>
            </Row>
            <Row title="Up-for-grabs chores" sub="Shared with Google Tasks">
              <Value>{household.choresList ? 'A Google list' : 'Not synced'}</Value>
            </Row>
          </>
        )}
      </Group>
      <Links household={household} />
    </>
  );
}

/** Calendars other apps publish: read by the Worker every hour, never changed. */
function Links({ household }: { household: HouseholdResponse }) {
  const q = useQuery<CalendarSubscriptionsResponse>(SUBSCRIPTIONS, { poll: false });
  const [editing, setEditing] = useState<CalendarSubscription | 'new' | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const list = q.data.value;
  const full = !!list && list.subscriptions.length >= list.limit;
  const names = new Map(household.members.map((m) => [m.id, m.name]));

  async function readAgain(s: CalendarSubscription) {
    setReading(s.id);
    try {
      const fresh = await api.post<CalendarSubscription>(`${SUBSCRIPTIONS}/${encodeURIComponent(s.id)}/refresh`);
      if (fresh.last_error) toast(`${s.name}: ${linkProblem(fresh.last_error)}`, { kind: 'error' });
      else toast(`${s.name} is up to date`);
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setReading(null);
      await refreshPrefix('/api/calendar');
    }
  }

  const state = (s: CalendarSubscription) =>
    s.last_error ? <span class={rows.bad}>Last read failed: {linkProblem(s.last_error)}</span> : s.last_synced_at === null ? 'Not read yet' : `Read ${ago(s.last_synced_at)}`;

  return (
    <Group
      title="Calendar links"
      note={full ? `A household can have ${list.limit} links. Remove one to add another.` : 'For school, sports, Outlook or Apple calendars. Read only: Mantle checks them every hour.'}
    >
      {list ? (
        list.subscriptions.map((s) => (
          <Row
            key={s.id}
            lead={<span class={rows.dot} style={{ background: s.color ?? 'var(--mute)' }} />}
            title={s.name}
            sub={
              <>
                {s.url}
                <br />
                {s.member_ids.length ? `For ${s.member_ids.map((id) => names.get(id) ?? id).join(', ')} · ` : ''}
                {state(s)}
              </>
            }
          >
            <IconButton icon="refresh-cw" size="sm" variant="ghost" aria-label={`Refresh ${s.name}`} disabled={reading !== null} loading={reading === s.id} onClick={() => void readAgain(s)} />
            <Button size="sm" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}>
              Edit
            </Button>
          </Row>
        ))
      ) : q.error.value ? (
        <FailedRow what="the links" retry={() => void q.refresh()} />
      ) : (
        <LoadingRows n={1} />
      )}
      {list && !list.subscriptions.length ? <Nothing>No links yet.</Nothing> : null}
      <ActionRow icon="link" label="Add calendar by link" disabled={full} onClick={() => setEditing('new')} />
      {editing ? <CalendarLinkSheet subscription={editing === 'new' ? null : editing} members={household.members} close={() => setEditing(null)} onSaved={() => void q.refresh()} /> : null}
    </Group>
  );
}
