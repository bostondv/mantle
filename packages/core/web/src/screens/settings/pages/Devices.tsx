// Devices: this device's name, everything else that is signed in (and removing it), and pairing a frame or tablet.
import { useEffect } from 'preact/hooks';
import type { DeviceInfo, DevicesResponse, RevokeDeviceResponse } from '@fd/shared';
import { Button, confirmSheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { mutate, refresh, useQuery } from '../../../data.ts';
import { deviceSettings, loadDeviceSettings, saveDeviceSettings } from '../../../device/settings.ts';
import { demo } from '../../../layout.ts';
import { ago, monthYear, shortDate } from '../../../shell/format.ts';
import { DEVICES, saveHousehold } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, FailedRow, FieldRow, Group, LoadingRows, Nothing, Row, ToggleRow } from '../rows.tsx';

function deviceIcon(d: DeviceInfo): string {
  if (d.kind === 'frame') return 'monitor';
  const ua = d.user_agent ?? '';
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Mobile|iPhone|Android/i.test(ua)) return 'smartphone';
  return 'laptop';
}

export default function Devices({ household }: PageProps) {
  const q = useQuery<DevicesResponse>(DEVICES, { poll: false });
  const devices = q.data.value?.devices;
  const self = devices?.find((d) => d.current);
  const others = devices?.filter((d) => !d.current);
  const name = deviceSettings.value?.name ?? self?.device_name;
  const names = new Map(household.members.map((m) => [m.id, m.name]));
  useEffect(() => {
    // without it the name is the one in the list
    loadDeviceSettings().catch(() => undefined);
  }, []);

  const rename = async (next: string) => {
    try {
      await saveDeviceSettings({ name: next });
      toast('Device renamed');
      void refresh(DEVICES);
      return true;
    } catch {
      toast('Couldn’t rename this device', { kind: 'error' });
      return false;
    }
  };

  const remove = async (d: DeviceInfo) => {
    const ok = await confirmSheet({
      title: `Remove ${d.device_name}?`,
      body: 'It will be signed out on its next request. To use it again, sign in or pair it again.',
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    try {
      await mutate<RevokeDeviceResponse, DevicesResponse>({
        optimistic: { [DEVICES]: (cur) => ({ devices: (cur?.devices ?? []).filter((x) => x.id !== d.id) }) },
        request: () => api.del<RevokeDeviceResponse>(`/api/devices/${d.id}`),
      });
      toast(`Removed ${d.device_name}`);
    } catch {
      toast(`Couldn’t remove ${d.device_name}`, { kind: 'error' });
    }
  };

  const about = (d: DeviceInfo) => [d.kind === 'frame' ? 'Frame' : d.member_id && names.get(d.member_id), `since ${shortDate(d.created_at)}`, `seen ${ago(d.last_seen_at)}`].filter(Boolean).join(' · ');

  return (
    <>
      <Group title="This device" note={self ? `Signed in until ${monthYear(self.expires_at)}.` : undefined}>
        {name === undefined ? <LoadingRows n={1} /> : <FieldRow title="Device name" value={name} maxLength={40} onSave={rename} />}
      </Group>
      <Group title="Also signed in">
        {others ? (
          others.length ? (
            others.map((d) => (
              <Row key={d.id} lead={deviceIcon(d)} title={d.device_name} sub={about(d)}>
                <Button size="sm" aria-label={`Remove ${d.device_name}`} onClick={() => void remove(d)}>
                  Remove
                </Button>
              </Row>
            ))
          ) : (
            <Nothing>No other devices are signed in.</Nothing>
          )
        ) : q.error.value ? (
          <FailedRow what="devices" retry={() => void q.refresh()} />
        ) : (
          <LoadingRows n={3} />
        )}
      </Group>
      <Group title="Frames">
        <ToggleRow
          title="Allow family settings on frames"
          sub="Names, colours, birthdays, new kids, family details, meals, pantry and navigation"
          checked={household.frameFamilySettings ?? true}
          onChange={(on) => void saveHousehold({ frame_family_settings: on }, { frameFamilySettings: on }, on ? 'Frames can change family settings' : 'Frames change only their own settings')}
        />
      </Group>
      {demo.value ? null : (
        <Group title="Add a device" note="Open Mantle on the new device. It shows a code to scan or type here.">
          <ActionRow icon="qr-code" label="Pair a frame or tablet" href="/pair/approve" />
        </Group>
      )}
    </>
  );
}
