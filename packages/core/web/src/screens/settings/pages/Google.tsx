// Sync > Google: the signed-in adult's Google account, connected here for calendars, lists and chores.
import { useState } from 'preact/hooks';
import type { GoogleStatus } from '@fd/shared';
import { confirmSheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { refresh } from '../../../data.ts';
import { shortDate } from '../../../shell/format.ts';
import { LISTS, MY_SYNCS, STATUS } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, FailedRow, Group, LoadingRows, Row, Tag, Warning } from '../rows.tsx';

export default function Google({ status, statusFailed, isPrimary }: PageProps) {
  const [leaving, setLeaving] = useState(false);
  const mine = status?.me;

  async function disconnect() {
    const ok = await confirmSheet({
      title: 'Disconnect Google?',
      body: `Your calendars and lists stop syncing until you connect again${isPrimary ? ', and so do the family’s calendar, shared chores and backups' : ''}. What is already in Google stays there.`,
      confirmLabel: 'Disconnect',
    });
    if (!ok) return;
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
  }

  if (status?.available === false) {
    return (
      <Group>
        <Row lead="calendar" title="Not available" sub="This server isn’t set up for Google accounts." />
      </Group>
    );
  }
  return (
    <>
      {mine?.needs_reconnect ? <Warning>Google asked for a new sign-in. Connect again to keep your calendars in sync.</Warning> : null}
      <Group note="Mantle’s server talks to Google. This device never holds your Google sign-in.">
        {statusFailed ? (
          <FailedRow what="Google" retry={() => void refresh(STATUS)} />
        ) : !mine ? (
          <LoadingRows n={2} />
        ) : mine.connected ? (
          <>
            <Row lead="mail" title={mine.email} sub={mine.connected_at ? `Connected ${shortDate(mine.connected_at)}` : undefined}>
              <Tag good>Connected</Tag>
            </Row>
            <ActionRow icon="log-out" label="Disconnect" danger loading={leaving} onClick={() => void disconnect()} />
          </>
        ) : (
          <>
            <Row lead="mail" title="No account connected" sub="Use the account that has your calendars." />
            <ActionRow icon="link" label="Connect Google" onClick={() => (location.href = '/api/google/connect')} />
          </>
        )}
      </Group>
    </>
  );
}
