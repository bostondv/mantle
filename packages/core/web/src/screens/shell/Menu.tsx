// Phone header menu (design/mocks/menu.html): the sections that don't fit the tab bar, plus settings and sign-out.
import type { DevicesResponse, HouseholdResponse } from '@fd/shared';
import { Avatar, ButtonSpinner, Card, Icon } from '@fd/ui';
import { useQuery } from '../../data.ts';
import { session } from '../../layout.ts';
import { usePageHeader } from '../../shell/header.ts';
import { useNav } from '../../shell/nav.ts';
import { useSignOut } from '../../signout.ts';
import styles from './Menu.module.css';

const Item = ({ icon, label, href, hint }: { icon: string; label: string; href: string; hint?: string }) => (
  <a class={styles.mi} href={href}>
    <Icon name={icon} />
    {label}
    {hint ? <small>{hint}</small> : null}
  </a>
);

const TABS = ['calendar', 'lists', 'meals'];

export default function Menu() {
  usePageHeader({ title: 'Menu', back: '/' });
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const devices = useQuery<DevicesResponse>('/api/devices', { poll: false });
  // the sections that are not tabs, ordered and hidden as on the side bar
  const sections = useNav().filter((n) => !TABS.includes(n.id));
  const me = session.value;
  const member = household.data.value?.members.find((m) => m.id === me?.member_id);
  const count = devices.data.value?.devices.length;

  const { leaving, signOut } = useSignOut();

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
        {sections.map((n) => (
          <Item key={n.id} icon={n.icon} label={n.label} href={n.href} />
        ))}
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
