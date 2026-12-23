// Calendars (adults): the family's built-in calendar, the subscribed links (read only) and the Google connection with the
// calendars it reads. The Google card is hidden when this server has no Google client (GoogleStatus.available is false): the
// built-in calendar and the links work without it.
import { useState } from 'preact/hooks';
import type { GoogleCalendarsResponse, GoogleStatus, HouseholdResponse, Member, PatchHouseholdRequest } from '@fd/shared';
import { Button, Card, EmptyState, Icon, Select, Sheet, Skeleton, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { refresh, type Query } from '../../data.ts';
import { shortDate } from '../../shell/format.ts';
import { calendarName, calendarText, failure, HOUSEHOLD, LISTS, MY_SYNCS, reloadHousehold, STATUS, useCalendars, withCurrent } from './common.ts';
import { Subscriptions } from './Subscriptions.tsx';
import styles from './Settings.module.css';

export function Calendars({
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
  const connected = status ? status.me.connected : statusFailed ? false : undefined;
  // the Google card needs the server's Google client: hidden when there is none (a failed status shows its own retry)
  const showGoogle = statusFailed || status?.available !== false;
  return (
    <section class={styles.section} id="calendars" aria-labelledby="calendars-title">
      <h2 class={styles.sectionTitle} id="calendars-title">
        Calendars
      </h2>
      <Card as="section" class={styles.card}>
        <h3 class={styles.groupTitle}>
          Family calendar <small>Built in</small>
        </h3>
        <p>Everyone in the family can add events. It works on its own, with no other calendar to connect.</p>
      </Card>
      <Subscriptions household={household} />
      {showGoogle ? (
        <GoogleCard household={household} me={me} primary={primary} status={status} statusFailed={statusFailed} connected={connected} />
      ) : null}
    </section>
  );
}

/** The Google connection: the account, connect or disconnect, the calendar you read and (the primary's) the family's Google calendar. */
function GoogleCard({
  household,
  me,
  primary,
  status,
  statusFailed,
  connected,
}: {
  household: HouseholdResponse;
  me: Member;
  primary: string;
  status: GoogleStatus | undefined;
  statusFailed: boolean;
  connected: boolean | undefined;
}) {
  const isPrimary = me.id === primary;
  const primaryName = household.members.find((m) => m.id === primary)?.name ?? 'the primary member';
  const yours = useCalendars(connected);
  const family = useCalendars(isPrimary ? connected : false);
  const mine = status?.me;

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>
        Google <small>{mine ? (mine.connected ? 'Connected' : 'Not connected') : ''}</small>
      </h3>
      <p>Sync events both ways and choose which Google calendars Mantle shows. The Worker makes every Google call, so this phone never holds the token.</p>
      {mine?.needs_reconnect ? (
        <div class={styles.warn} role="alert">
          Google asked for a new sign-in. Connect again to keep your calendars in sync.
        </div>
      ) : null}
      {status ? (
        <GoogleAccount status={status} />
      ) : statusFailed ? (
        <EmptyState class={styles.err} icon="link" title="Couldn’t load Google" action={<Button size="sm" onClick={() => void refresh(STATUS)}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <div class={styles.skel}>
          <Skeleton height={44} radius={12} />
        </div>
      )}
      <YourCalendar me={me} connected={connected} calendars={yours} />
      <FamilyGoogleCalendar household={household} isPrimary={isPrimary} primaryName={primaryName} connected={connected} calendars={family} />
    </Card>
  );
}

/** Your account, with connect and disconnect. */
function GoogleAccount({ status }: { status: GoogleStatus }) {
  const [disconnecting, setDisconnecting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const me = status.me;

  const disconnect = async () => {
    setDisconnecting(false);
    setLeaving(true);
    try {
      await api.post<GoogleStatus>('/api/google/disconnect');
      toast('Google disconnected');
      await Promise.all([refresh(STATUS), refresh(LISTS), refresh(MY_SYNCS)]);
    } catch {
      toast('Couldn’t disconnect Google', { kind: 'error' });
    } finally {
      setLeaving(false);
    }
  };

  return (
    <>
      <div class={styles.d}>
        <span class={styles.ic}>
          <Icon name="mail" />
        </span>
        <div>
          <b>{me.connected ? me.email : 'No account connected'}</b>
          <small>{me.connected && me.connected_at ? `Connected ${shortDate(me.connected_at)}` : 'Use the account that owns your calendars.'}</small>
        </div>
        {me.connected ? (
          <Button size="sm" loading={leaving} onClick={() => setDisconnecting(true)}>
            Disconnect
          </Button>
        ) : (
          <Button size="sm" variant="primary" icon="link" onClick={() => (location.href = '/api/google/connect')}>
            Connect Google
          </Button>
        )}
      </div>
      {disconnecting ? (
        <Sheet
          title="Disconnect Google?"
          onClose={() => setDisconnecting(false)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setDisconnecting(false)}>
                Cancel
              </Button>
              <Button size="lg" variant="danger" onClick={() => void disconnect()}>
                Disconnect
              </Button>
            </>
          }
        >
          <p class={styles.sheetBody}>Your calendars and lists stop syncing until you connect again. Events and lists already in Google stay put.</p>
        </Sheet>
      ) : null}
    </>
  );
}

/** Your calendar: one of your Google calendars, owned by you. */
function YourCalendar({ me, connected, calendars }: { me: Member; connected: boolean | undefined; calendars: Query<GoogleCalendarsResponse | undefined> }) {
  const [busy, setBusy] = useState(false);
  const list = calendars.data.value?.calendars;

  async function choose(calendar: string) {
    setBusy(true);
    try {
      await api.patch(`/api/household/members/${me.id}`, { calendar: calendar || null, calendar_owner: me.id });
      await reloadHousehold();
      toast('Calendar saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (connected === undefined) body = <Skeleton height={48} radius={12} />;
  else if (!connected) body = <p class={styles.hint}>Connect Google above to pick your calendar.</p>;
  else if (!list) body = calendars.error.value ? <p class={styles.err}>Couldn’t load your Google calendars.</p> : <Skeleton height={48} radius={12} />;
  else {
    const rows = list.map((c) => ({ value: c.id, label: c.primary ? `${c.title} (primary)` : c.title }));
    body = (
      <Select
        label="Your calendar"
        value={me.calendar ?? ''}
        disabled={busy}
        hint={me.calendar ? `Shows ${calendarName(me.calendar, list)} on the family calendar views.` : 'Pick one of your calendars to show its events.'}
        onValue={(v) => void choose(v)}
        options={withCurrent(me.calendar ?? '', { value: '', label: 'None' }, rows)}
      />
    );
  }

  return <div class={styles.pick}>{body}</div>;
}

/** The Google calendar the family's events are on: the primary's account (the primary edits; others see it read only). */
function FamilyGoogleCalendar({
  household,
  isPrimary,
  primaryName,
  connected,
  calendars,
}: {
  household: HouseholdResponse;
  isPrimary: boolean;
  primaryName: string;
  connected: boolean | undefined;
  calendars: Query<GoogleCalendarsResponse | undefined>;
}) {
  const [busy, setBusy] = useState(false);
  const list = calendars.data.value?.calendars;
  const current = household.calendar ?? '';

  async function choose(calendar: string) {
    setBusy(true);
    try {
      await api.patch(HOUSEHOLD, { calendar: calendar || null } satisfies PatchHouseholdRequest);
      await reloadHousehold();
      toast('Family calendar saved');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (!isPrimary) {
    body = (
      <p class={styles.saved}>
        Managed by {primaryName}: {current ? <b>{calendarText(current)}</b> : <b>the primary calendar</b>}
      </p>
    );
  } else if (connected === undefined) {
    body = <Skeleton height={48} radius={12} />;
  } else if (!connected || (calendars.error.value && !list)) {
    body = <p class={styles.hint}>{connected ? 'Couldn’t load your Google calendars.' : 'Connect Google above to pick the calendar for the family’s events.'}</p>;
  } else if (!list) {
    body = <Skeleton height={48} radius={12} />;
  } else {
    const rows = list.map((c) => ({ value: c.id, label: c.primary ? `${c.title} (primary)` : c.title }));
    body = (
      <Select
        label="Family Google calendar"
        value={current}
        disabled={busy}
        hint="The calendar the family’s events are on, through the primary member’s Google."
        onValue={(v) => void choose(v)}
        options={withCurrent(current, { value: '', label: 'Primary calendar' }, rows)}
      />
    );
  }

  return <div class={styles.pick}>{body}</div>;
}
