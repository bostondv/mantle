// Pending invitations (Settings > Household, under Members): who each link is for and when it ends. Making one is for an adult;
// a link can be revoked until it is used or ends. The link itself is never listed again (the Worker keeps only its hash).
import { useState } from 'preact/hooks';
import type { HouseholdResponse } from '@fd/shared';
import { Button, Card, EmptyState, Skeleton, confirmSheet, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { useQuery } from '../../data.ts';
import { shortDate } from '../../shell/format.ts';
import { failure, INVITES } from './common.ts';
import { InviteSheet } from './sheets/InviteSheet.tsx';
import styles from './Settings.module.css';

/** A pending invitation: a new adult's name, or the listed member it is for, and when it ends. Never the link. */
export interface PendingInvite {
  id: string;
  member_id: string;
  new_member: boolean;
  name: string | null;
  created_at: number;
  expires_at: number;
}

export interface PendingInvites {
  invites: PendingInvite[];
}

export function Invites({ household }: { household: HouseholdResponse }) {
  const q = useQuery<PendingInvites>(INVITES, { poll: false });
  const [making, setMaking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const names = new Map(household.members.map((m) => [m.id, m.name]));
  const list = q.data.value?.invites;

  const who = (inv: PendingInvite) => (inv.new_member ? (inv.name ?? 'someone new') : (names.get(inv.member_id) ?? 'a listed adult'));

  async function revoke(inv: PendingInvite) {
    const ok = await confirmSheet({
      title: `Revoke the link for ${who(inv)}?`,
      body: 'The link stops working. You can make a new one at any time.',
      confirmLabel: 'Revoke',
    });
    if (!ok) return;
    setBusyId(inv.id);
    try {
      await api.del(`${INVITES}/${encodeURIComponent(inv.id)}`);
      toast('Link revoked');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusyId(null);
      await q.refresh();
    }
  }

  let body;
  if (list) {
    body = list.length ? (
      <div class={styles.subs}>
        {list.map((inv) => (
          <div class={styles.inviteRow} key={inv.id}>
            <div class={styles.subText}>
              <b>{who(inv)}</b>
              <small>Link ends {shortDate(inv.expires_at)}</small>
            </div>
            <Button size="sm" disabled={busyId !== null} loading={busyId === inv.id} onClick={() => void revoke(inv)}>
              Revoke
            </Button>
          </div>
        ))}
      </div>
    ) : (
      <p class={styles.hint}>No invitations waiting. Make a link to add an adult.</p>
    );
  } else if (q.error.value) {
    body = (
      <EmptyState class={styles.err} icon="users" title="Couldn’t load invitations" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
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
      <h3 class={styles.groupTitle}>Invitations</h3>
      <p>An adult joins with a link. Each link ends after a week.</p>
      {body}
      <Button variant="secondary" icon="user-plus" block class={styles.add} onClick={() => setMaking(true)}>
        Invite someone
      </Button>
      {making ? <InviteSheet household={household} close={() => setMaking(false)} onMade={() => void q.refresh()} /> : null}
    </Card>
  );
}
