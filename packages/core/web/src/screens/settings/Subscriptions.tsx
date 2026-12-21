// Subscribed links (adults): calendars other apps publish (a school, a sports league, a shared Outlook or Apple calendar). They
// show read only; the Worker reads them hourly and says why a read failed (routes/subscriptions.ts). Add, change, read again now.
import { useState } from 'preact/hooks';
import type { CalendarSubscription, CalendarSubscriptionsResponse, HouseholdResponse } from '@fd/shared';
import { Button, Card, EmptyState, Skeleton, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { refreshPrefix, useQuery } from '../../data.ts';
import { ago } from '../../shell/format.ts';
import { failure, linkProblem, SUBSCRIPTIONS } from './common.ts';
import { CalendarLinkSheet } from './sheets/CalendarLinkSheet.tsx';
import styles from './Settings.module.css';

/** One line under a link: its last read, or why it failed. */
function readLine(s: CalendarSubscription): string {
  if (s.last_error) return `Last read failed: ${linkProblem(s.last_error)}`;
  if (s.last_synced_at !== null) return `Read ${ago(s.last_synced_at)}`;
  return 'Not read yet';
}

export function Subscriptions({ household }: { household: HouseholdResponse }) {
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

  let body;
  if (list) {
    body = list.subscriptions.length ? (
      <div class={styles.subs}>
        {list.subscriptions.map((s) => (
          <div class={styles.subRow} key={s.id}>
            <span class={styles.subDot} style={{ background: s.color ?? 'var(--mute)' }} aria-hidden="true" />
            <div class={styles.subText}>
              <b>{s.name}</b>
              <small>
                <span>{s.url}</span>
                {s.member_ids.length ? <span>Shows as {s.member_ids.map((id) => names.get(id) ?? id).join(', ')}</span> : null}
                <span class={s.last_error ? styles.subErr : undefined} role={s.last_error ? 'status' : undefined}>
                  {readLine(s)}
                </span>
              </small>
            </div>
            <div class={styles.subActions}>
              <Button size="sm" disabled={reading !== null} onClick={() => void readAgain(s)}>
                {reading === s.id ? 'Reading…' : 'Refresh'}
              </Button>
              <Button size="sm" onClick={() => setEditing(s)}>
                Edit
              </Button>
            </div>
          </div>
        ))}
      </div>
    ) : (
      <p class={styles.hint}>No links yet. Add a school, sports, Outlook or Apple shared calendar. It shows read only.</p>
    );
  } else if (q.error.value) {
    body = (
      <EmptyState class={styles.err} icon="link" title="Couldn’t load the links" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
        Check your connection and try again.
      </EmptyState>
    );
  } else {
    body = (
      <div class={styles.skel}>
        <Skeleton height={44} radius={12} />
      </div>
    );
  }

  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.groupTitle}>
        Subscribed links <small>Read only</small>
      </h3>
      <p>Calendars other apps publish. Mantle reads them every hour and never changes them.</p>
      {body}
      <Button variant="secondary" icon="link" block class={styles.add} disabled={full} onClick={() => setEditing('new')}>
        Add calendar by link
      </Button>
      {full ? <p class={styles.hint}>A household can have {list!.limit} links. Remove one to add another.</p> : null}
      {editing ? (
        <CalendarLinkSheet
          subscription={editing === 'new' ? null : editing}
          members={household.members}
          close={() => setEditing(null)}
          onSaved={() => void q.refresh()}
        />
      ) : null}
    </Card>
  );
}
