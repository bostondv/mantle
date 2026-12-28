// Settings. An adult on a phone or laptop gets an index (you, the family, the household account) and a page for each row, at its own
// address (pages.ts, router.ts). Phones show one or the other; wide screens show the index beside the page, and /settings opens the first
// one. A frame (or a kid's phone, which is a frame for every permission) gets its own settings only, whatever the address.
import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { GoogleStatus, HouseholdResponse } from '@fd/shared';
import { Button, EmptyState, Icon, toast } from '@fd/ui';
import { extraSettingsCards } from '../../extensions.ts';
import { useQuery } from '../../data.ts';
import { demo, session, useLayout } from '../../layout.ts';
import { current, navigate } from '../../router.ts';
import { usePageHeader } from '../../shell/header.ts';
import { GOOGLE_RESULTS, HOUSEHOLD, STATUS } from './common.ts';
import { FrameSettings } from './Frame.tsx';
import { Index } from './SettingsIndex.tsx';
import { type AnyLoader, preload, readyPage } from './loader.ts';
import { cardPath, pageAt, PAGES, type PageProps } from './pages.ts';
import { Group, LoadingRows } from './rows.tsx';
import rows from './rows.module.css';
import styles from './shell.module.css';

export default function Settings() {
  return session.value?.role === 'frame' ? <DeviceSettings /> : <AdultSettings />;
}

function DeviceSettings() {
  usePageHeader({ title: 'Settings', back: '/menu' });
  return <FrameSettings />;
}

function AdultSettings() {
  const phone = useLayout() === 'phone';
  const { path, query } = current.value;
  const household = useQuery<HouseholdResponse>(HOUSEHOLD, { poll: false });
  const google = useQuery<GoogleStatus>(STATUS, { poll: false });
  const h = household.data.value;
  const status = google.data.value;

  // wide screens always show a page: the first one, until one is chosen
  const shown = path === '/settings' && !phone ? PAGES[0]!.path : path;
  const found = pageAt(shown);
  const foundCard = found ? undefined : extraSettingsCards().find((c) => cardPath(c.id) === shown);
  // a demo has no such page, whatever the address
  const hidden = !!demo.value && (found?.noDemo === true || !!foundCard);
  useEffect(() => {
    if (hidden) navigate('/settings', { replace: true });
  }, [hidden]);
  const page = hidden ? undefined : found;
  const card = hidden ? undefined : foundCard;
  const title = page?.title ?? card?.label;
  const parent = page?.parent ? pageAt(page.parent) : undefined;
  usePageHeader(phone && title ? { title, back: parent?.path ?? '/settings' } : { title: 'Settings', back: '/menu', fill: true });

  const result = query.get('google');
  useEffect(() => {
    // the Google connect callback comes back with the result in the URL (an older link lands on /settings)
    if (!result) return;
    const message = GOOGLE_RESULTS[result];
    if (message) toast(message.text, message.error ? { kind: 'error' } : {});
    navigate('/settings/sync', { replace: true });
  }, [result]);

  const me = h?.members.find((m) => m.id === session.value?.member_id);
  let body;
  if (card) {
    body = <Loaded key={shown} load={card.load} props={{}} />;
  } else if (household.error.value && !h) {
    body = (
      <EmptyState class={styles.failed} icon="wifi" title="Couldn’t load Settings" action={<Button variant="primary" onClick={() => void household.refresh()}>Try again</Button>}>
        Check your connection and try again.
      </EmptyState>
    );
  } else if (page) {
    const statusFailed = !status && !!google.error.value;
    // undefined while the Google status loads; a failed status counts as not connected
    const connected = status ? status.me.connected : statusFailed ? false : undefined;
    const props: PageProps | null =
      h && me
        ? {
            household: h,
            me,
            isPrimary: me.id === h.primaryMember,
            primaryName: h.members.find((m) => m.id === h.primaryMember)?.name ?? 'the primary member',
            status,
            statusFailed,
            connected,
            canSync: h.mockCalendar ? true : connected,
          }
        : null;
    body = <Loaded key={shown} load={page.load} props={props} />;
  }

  if (phone) {
    if (title) return <div class={styles.phonePage}>{body}</div>;
    return <Index household={h} me={me} status={status} statusFailed={!status && !!google.error.value} path={null} />;
  }
  return (
    <div class={styles.split}>
      <div class={styles.side}>
        <Index household={h} me={me} status={status} statusFailed={!status && !!google.error.value} path={shown} />
      </div>
      <div class={styles.main} key={shown}>
        <div class={styles.column}>
          {parent ? (
            <a class={styles.up} href={parent.path}>
              <Icon name="chevron-left" />
              {parent.title}
            </a>
          ) : null}
          <h2 class={styles.title}>{title}</h2>
          {body}
        </div>
      </div>
    </div>
  );
}

/** A page whose code loads when it is opened. `props` is null while what it needs loads. */
function Loaded({ load, props }: { load: AnyLoader; props: object | null }) {
  const [C, setC] = useState<ComponentType<object> | undefined>(() => readyPage(load));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (C) return;
    let live = true;
    preload(load).then(
      (loaded) => live && setC(() => loaded),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [load]);
  if (failed) {
    return (
      <EmptyState class={styles.failed} icon="wifi" title="Couldn’t open this page" action={<Button variant="primary" onClick={() => location.reload()}>Reload</Button>}>
        Check your connection and try again.
      </EmptyState>
    );
  }
  if (!C || !props) {
    return (
      <div class={rows.page} aria-busy="true">
        <Group>
          <LoadingRows n={3} />
        </Group>
      </div>
    );
  }
  return (
    <div class={rows.page}>
      <C {...props} />
    </div>
  );
}
