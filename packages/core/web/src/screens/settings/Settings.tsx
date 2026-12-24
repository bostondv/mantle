// Settings (docs/design/per-user-sync.md, "Settings (personal)"). An adult on a phone or laptop gets You, Household, Calendars,
// Household Google, Pantry, Devices, Connected apps and Data, then the sections the product adds (startApp settingsCards). A frame (or a kid's
// phone, which is a frame for every permission) gets its own settings only.
import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { GoogleStatus, HouseholdResponse } from '@fd/shared';
import { Button, EmptyState, Skeleton, toast } from '@fd/ui';
import { type SettingsCard, extraSettingsCards } from '../../extensions.ts';
import { useQuery } from '../../data.ts';
import { session } from '../../layout.ts';
import { usePageHeader } from '../../shell/header.ts';
import { Calendars } from './Calendars.tsx';
import { ConnectedApps } from './ConnectedApps.tsx';
import { Data } from './Data.tsx';
import { Devices } from './Devices.tsx';
import { FrameSettings } from './Frame.tsx';
import { GOOGLE_RESULTS, HOUSEHOLD, STATUS } from './common.ts';
import { Pantry } from './Pantry.tsx';
import { Household } from './Household.tsx';
import { HouseholdGoogle } from './HouseholdGoogle.tsx';
import { SECTIONS } from './sections.ts';
import { You } from './You.tsx';
import styles from './Settings.module.css';

export default function Settings() {
  usePageHeader({ title: 'Settings', back: '/menu' });
  if (session.value?.role === 'frame') return <FrameSettings />;
  return <AdultSettings />;
}

/** The sections an adult sees. Each one reads what it needs; the household and the Google status are shared. */
function AdultSettings() {
  const household = useQuery<HouseholdResponse>(HOUSEHOLD, { poll: false });
  const google = useQuery<GoogleStatus>(STATUS, { poll: false });
  const h = household.data.value;
  const status = google.data.value;
  const statusFailed = !status && !!google.error.value;
  const me = h?.members.find((m) => m.id === session.value?.member_id);
  const extra = extraSettingsCards();

  useEffect(() => {
    // the Google connect callback comes back here with the result in the URL
    const result = new URLSearchParams(location.search).get('google');
    if (!result) return;
    const message = GOOGLE_RESULTS[result];
    if (message) toast(message.text, message.error ? { kind: 'error' } : {});
    history.replaceState(null, '', '/settings');
  }, []);

  if (household.error.value && !h) {
    return (
      <EmptyState class={styles.err} icon="wifi" title="Couldn’t load Settings" action={<Button variant="primary" onClick={() => void household.refresh()}>Try again</Button>}>
        Check your connection and try again.
      </EmptyState>
    );
  }
  if (!h || !me) {
    return (
      <div class={styles.skel}>
        <Skeleton height={28} width="40%" />
        <Skeleton height={160} radius={20} />
        <Skeleton height={160} radius={20} />
      </div>
    );
  }
  // undefined while the Google status loads; a failed status counts as not connected
  const connected = status ? status.me.connected : statusFailed ? false : undefined;
  return (
    <div class={styles.page}>
      <nav class={styles.nav} aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <button key={s.id} type="button" onClick={() => document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
            {s.label}
          </button>
        ))}
        {extra.map((c) => (
          <button key={c.id} type="button" onClick={() => document.getElementById(c.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
            {c.label}
          </button>
        ))}
      </nav>
      <div class={styles.content}>
        <You me={me} primary={h.primaryMember} householdName={h.name} status={status} statusFailed={statusFailed} />
        <Household household={h} me={me} primary={h.primaryMember} connected={connected} />
        <Calendars household={h} me={me} primary={h.primaryMember} status={status} statusFailed={statusFailed} />
        <HouseholdGoogle household={h} me={me} primary={h.primaryMember} status={status} statusFailed={statusFailed} />
        <Pantry />
        <Devices />
        <ConnectedApps />
        <Data />
        {extra.map((c) => (
          <ExtraCard key={c.id} card={c} />
        ))}
      </div>
    </div>
  );
}

/** A Settings section the product added (startApp settingsCards): its code loads on first view. A failed load says so. */
function ExtraCard({ card }: { card: SettingsCard }) {
  const [Body, setBody] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    card.load().then(
      (m) => {
        if (live) setBody(() => m.default);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [card]);
  return (
    <div id={card.id} class={styles.section}>
      {Body ? <Body /> : failed ? <EmptyState class={styles.err} icon="wifi" title={`Couldn’t open ${card.label}`}>Check your connection and try again.</EmptyState> : <Skeleton height={160} radius={20} />}
    </div>
  );
}
