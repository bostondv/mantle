// Notification settings: per-member push categories, master toggle, native device registration, and how the host's own
// notices arrive (only when the server sends `notice`).
import { useState } from 'preact/hooks';
import type { NoticeChannel, PushPrefs, PushPrefsResponse, PushRegisterResponse } from '@fd/shared';
import { toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, refresh, useQuery } from '../../data.ts';
import { getNativeBridge } from '../../native.ts';
import type { PageProps } from './pages.ts';
import { ActionRow, FailedRow, Group, LoadingRows, Row, SelectRow, ToggleRow, Value } from './rows.tsx';

const PUSH_PREFS = '/api/push/prefs';

const CHANNELS: { value: NoticeChannel; label: string; done: string }[] = [
  { value: 'both', label: 'Push and email', done: 'You’ll get these by push and email' },
  { value: 'push', label: 'Push', done: 'You’ll get these by push' },
  { value: 'email', label: 'Email', done: 'You’ll get these by email' },
];

const deviceCountText = (n: number) => {
  if (n === 0) return 'No devices registered';
  return n === 1 ? '1 device' : `${n} devices`;
};

export default function NotificationsPage(_props: PageProps) {
  const q = useQuery<PushPrefsResponse>(PUSH_PREFS, { poll: false });
  const [enabling, setEnabling] = useState(false);
  const data = q.data.value;
  const bridge = getNativeBridge();
  const canEnableHere = typeof bridge?.requestPushToken === 'function';

  async function updatePref<K extends keyof PushPrefs>(key: K, value: PushPrefs[K], done: string) {
    if (!data) return;
    try {
      await mutate<PushPrefsResponse, PushPrefsResponse>({
        optimistic: { [PUSH_PREFS]: (cur) => (cur ? { ...cur, [key]: value } : cur!) },
        request: () => api.patch<PushPrefsResponse>(PUSH_PREFS, { [key]: value }),
        invalidate: [PUSH_PREFS],
      });
      toast(done);
    } catch {
      toast('Couldn’t save notification setting', { kind: 'error' });
    }
  }

  async function updateChannel(channel: NoticeChannel) {
    try {
      await mutate<PushPrefsResponse, PushPrefsResponse>({
        optimistic: { [PUSH_PREFS]: (cur) => (cur?.notice ? { ...cur, notice: { ...cur.notice, channel } } : cur!) },
        request: () => api.patch<PushPrefsResponse>(PUSH_PREFS, { notice: channel }),
        invalidate: [PUSH_PREFS],
      });
      toast(CHANNELS.find((c) => c.value === channel)!.done);
    } catch {
      toast('Couldn’t save notification setting', { kind: 'error' });
    }
  }

  async function enableOnThisDevice() {
    if (!bridge?.requestPushToken || enabling) return;
    setEnabling(true);
    try {
      const reg = await bridge.requestPushToken();
      if (!reg) {
        toast('Notifications were not enabled on this device', { kind: 'error' });
        return;
      }
      await api.post<PushRegisterResponse>('/api/push/register', {
        platform: reg.platform,
        token: reg.token,
      });
      await refresh(PUSH_PREFS);
      toast('Notifications enabled on this device');
    } catch {
      toast('Couldn’t enable notifications on this device', { kind: 'error' });
    } finally {
      setEnabling(false);
    }
  }

  if (q.error.value && !data) {
    return (
      <Group>
        <FailedRow what="notification settings" retry={() => void q.refresh()} />
      </Group>
    );
  }

  if (!data) {
    return (
      <>
        <Group>
          <LoadingRows n={1} />
        </Group>
        <Group title="Alerts">
          <LoadingRows n={4} />
        </Group>
      </>
    );
  }

  const categoriesDisabled = !data.enabled;
  const notice = data.notice;

  return (
    <>
      <Group
        title="Push notifications"
        note={data.configured ? undefined : 'Push delivery isn’t configured on this server yet.'}
      >
        <ToggleRow
          title="Allow notifications"
          sub={notice ? 'Send push notifications to your signed-in mobile devices' : 'Send alerts to your signed-in mobile devices'}
          checked={data.enabled}
          onChange={(on) => void updatePref('enabled', on, on ? 'Notifications turned on' : 'Notifications turned off')}
        />
      </Group>

      <Group title={notice ? 'Push alerts' : 'Alerts'}>
        <ToggleRow
          title="Calendar"
          sub="Leave soon reminders before timed events"
          checked={data.calendar}
          disabled={categoriesDisabled}
          onChange={(on) => void updatePref('calendar', on, on ? 'Calendar alerts on' : 'Calendar alerts off')}
        />
        <ToggleRow
          title="Chores"
          sub="Evening reminder for unfinished chores"
          checked={data.chores}
          disabled={categoriesDisabled}
          onChange={(on) => void updatePref('chores', on, on ? 'Chore reminders on' : 'Chore reminders off')}
        />
        <ToggleRow
          title="Meal prep"
          sub="Heads-up for tonight’s dinner prep"
          checked={data.meals}
          disabled={categoriesDisabled}
          onChange={(on) => void updatePref('meals', on, on ? 'Meal prep alerts on' : 'Meal prep alerts off')}
        />
        <ToggleRow
          title="Shared lists"
          sub="Updates when shared lists change"
          checked={data.lists}
          disabled={categoriesDisabled}
          onChange={(on) => void updatePref('lists', on, on ? 'List alerts on' : 'List alerts off')}
        />
      </Group>

      {notice ? (
        <Group
          title={notice.title}
          note={!data.enabled || data.device_count === 0 ? 'You’ll get these by email until notifications are on for a device.' : undefined}
        >
          <SelectRow
            title="Send by"
            sub={notice.help}
            label={`Send ${notice.title} by`}
            value={notice.channel}
            options={CHANNELS}
            onValue={(value) => void updateChannel(value as NoticeChannel)}
          />
        </Group>
      ) : null}

      <Group
        title="Devices"
        note="Manage notifications in the Mantle mobile app to register a phone."
      >
        <Row title="Registered devices" sub="Devices that receive your push alerts">
          <Value>{deviceCountText(data.device_count)}</Value>
        </Row>
        {canEnableHere ? (
          <ActionRow
            icon="smartphone"
            label="Enable notifications on this device"
            loading={enabling}
            onClick={() => void enableOnThisDevice()}
          />
        ) : null}
      </Group>
    </>
  );
}
