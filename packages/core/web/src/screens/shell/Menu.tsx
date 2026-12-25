// Phone header menu (design/mocks/menu.html): the sections that don't fit the tab bar, plus settings and sign-out.
import type { DevicesResponse, HouseholdResponse } from '@fd/shared';
import { useState } from 'preact/hooks';
import { Avatar, ButtonSpinner, Card, Icon } from '@fd/ui';
import { api } from '../../api.ts';
import { useQuery } from '../../data.ts';
import { session } from '../../layout.ts';
import { forgetBoot } from '../../net.ts';
import { usePageHeader } from '../../shell/header.ts';
import styles from './Menu.module.css';

const Item = ({ icon, label, href, hint }: { icon: string; label: string; href: string; hint?: string }) => (
  <a class={styles.mi} href={href}>
    <Icon name={icon} />
    {label}
    {hint ? <small>{hint}</small> : null}
  </a>
);

export default function Menu() {
  usePageHeader({ title: 'Menu', back: '/' });
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const devices = useQuery<DevicesResponse>('/api/devices', { poll: false });
  const me = session.value;
  const member = household.data.value?.members.find((m) => m.id === me?.member_id);
  const count = devices.data.value?.devices.length;

  const [leaving, setLeaving] = useState(false);
  const signOut = async () => {
    setLeaving(true);
    try {
      await api.post('/api/auth/signout');
    } finally {
      forgetBoot();
      location.href = '/signin';
    }
  };

  return (
    <div class={styles.menu}>
      <Card class={styles.me}>
        {member ? <Avatar member={member} /> : <Icon name={me?.kind === 'frame' ? 'monitor' : 'smartphone'} />}
        <div>
          <b>{member?.name ?? me?.device_name ?? 'This device'}</b>
          <small>{member ? `Signed in · ${me?.device_name}` : 'Signed in as a device'}</small>
        </div>
      </Card>
      <Card class={styles.grp} pad={false}>
        <Item icon="book-open" label="Recipes" href="/recipes" />
        <Item icon="square-check-big" label="Chores" href="/chores" />
        <Item icon="image" label="Photos" href="/photos" />
        <Item icon="sticky-note" label="Notes" href="/notes" />
        <Item icon="brush" label="Draw" href="/draw/gallery" />
        <Item icon="cloud-sun" label="Weather" href="/weather" />
      </Card>
      <Card class={styles.grp} pad={false}>
        <Item icon="settings" label="Settings" href="/settings" />
        <Item icon="smartphone" label="Devices" href="/settings/devices" hint={count !== undefined ? String(count) : undefined} />
        <button type="button" class={`${styles.mi}${leaving ? ' fd-loading' : ''}`} disabled={leaving} aria-busy={leaving || undefined} onClick={() => void signOut()}>
          <Icon name="log-out" />
          Sign out
          {leaving ? <ButtonSpinner /> : null}
        </button>
      </Card>
    </div>
  );
}
