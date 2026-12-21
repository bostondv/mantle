// Devices (adults): every frame and phone with access, and removing one. Frames see only their own settings (Frame.tsx).
import { useState } from 'preact/hooks';
import type { DeviceInfo, DevicesResponse, HouseholdResponse, RevokeDeviceResponse } from '@fd/shared';
import { Button, Card, EmptyState, Icon, Sheet, Skeleton, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { mutate, useQuery } from '../../data.ts';
import { ago, monthYear, shortDate } from '../../shell/format.ts';
import { DEVICES, HOUSEHOLD } from './common.ts';
import styles from './Settings.module.css';

function deviceIcon(d: DeviceInfo): string {
  if (d.kind === 'frame') return 'monitor';
  const ua = d.user_agent ?? '';
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Mobile|iPhone|Android/i.test(ua)) return 'smartphone';
  return 'laptop';
}

export function Devices() {
  const q = useQuery<DevicesResponse>(DEVICES, { poll: false });
  const household = useQuery<HouseholdResponse>(HOUSEHOLD, { poll: false });
  const [removing, setRemoving] = useState<DeviceInfo | null>(null);
  const devices = q.data.value?.devices;
  const names = new Map(household.data.value?.members.map((m) => [m.id, m.name]));

  const remove = async (d: DeviceInfo) => {
    setRemoving(null);
    try {
      const res = await mutate<RevokeDeviceResponse, DevicesResponse>({
        optimistic: { [DEVICES]: (cur) => ({ devices: (cur?.devices ?? []).filter((x) => x.id !== d.id) }) },
        request: () => api.del<RevokeDeviceResponse>(`/api/devices/${d.id}`),
      });
      if (res.signed_out) {
        location.href = '/signin';
        return;
      }
      toast(`Removed ${d.device_name}`);
    } catch {
      toast(`Couldn’t remove ${d.device_name}`, { kind: 'error' });
    }
  };

  const err = q.error.value;
  return (
    <Card as="section" class={styles.card} id="devices">
      <h2>
        Devices {devices ? <small>{devices.length} signed in</small> : null}
      </h2>
      <p>Every frame and phone with access. Removing one signs it out on its next request.</p>
      {devices ? (
        devices.map((d) => (
          <div class={styles.d} key={d.id}>
            <span class={styles.ic}>
              <Icon name={deviceIcon(d)} />
            </span>
            <div>
              <b>
                {d.device_name}
                {d.current ? <span class={styles.this}>This device</span> : null}
              </b>
              <small>
                {[
                  d.kind === 'frame' ? 'Frame' : 'Signed in',
                  d.member_id && names.get(d.member_id),
                  `since ${shortDate(d.created_at)}`,
                  d.current ? `expires ${monthYear(d.expires_at)}` : `seen ${ago(d.last_seen_at)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
            {d.current ? <span /> : <Button size="sm" onClick={() => setRemoving(d)}>Remove</Button>}
          </div>
        ))
      ) : err ? (
        <EmptyState class={styles.err} icon="smartphone" title="Couldn’t load devices" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <div class={styles.skel}>
          <Skeleton height={44} radius={12} />
          <Skeleton height={44} radius={12} />
          <Skeleton height={44} radius={12} />
        </div>
      )}
      <div class={styles.pair}>
        <Icon name="qr-code" />
        <div>
          <b>Add a frame or tablet</b>
          <small>Open the dashboard on the new device. It shows a code and a QR code. Scan it with a signed-in phone, or tap Pair a device here, to approve.</small>
        </div>
        <Button variant="primary" icon="plus" href="/pair/approve">
          Pair a device
        </Button>
      </div>
      {removing ? (
        <Sheet
          title={`Remove ${removing.device_name}?`}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button size="lg" variant="danger" onClick={() => void remove(removing)}>
                Remove
              </Button>
            </>
          }
        >
          <p class={styles.sheetBody}>
            {removing.current ? 'This signs you out here too. ' : ''}It will be signed out on its next request. To use it again, sign in or pair it again.
          </p>
        </Sheet>
      ) : null}
    </Card>
  );
}
