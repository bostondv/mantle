// The Settings index: a search field over the groups of pages. Each row says in a line how things stand now. On wide screens it is the
// column beside the page, with the open page's row marked.
import type { ComponentChildren, ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { DevicesResponse, GoogleStatus, HouseholdResponse, ImportTokenStatus, McpTokensResponse, Member, PantryResponse } from '@fd/shared';
import { Avatar, SearchField } from '@fd/ui';
import { extraSettingsCards, type SettingsCard } from '../../extensions.ts';
import { useQuery } from '../../data.ts';
import { demo } from '../../layout.ts';
import { current, navigate } from '../../router.ts';
import { ago } from '../../shell/format.ts';
import { useSignOut } from '../../signout.ts';
import { DEVICES, IMPORT_TOKEN, INVITES, MCP_TOKENS, PANTRY, type PendingInvites } from './common.ts';
import { preload } from './loader.ts';
import { cardPath, findSettings, pageAt, rowOf, type Viewer } from './pages.ts';
import { ActionRow, Group, LinkRow, Nothing } from './rows.tsx';
import styles from './shell.module.css';

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** Holds the second line's height until it is known. */
const WAIT = '\u00a0';

function syncLine(s: GoogleStatus | undefined, failed: boolean): string {
  if (!s) return failed ? 'Accounts, calendars, lists' : WAIT;
  if (!s.available) return 'Calendars, lists, chores';
  if (s.me.needs_reconnect) return 'Google needs a new sign-in';
  return s.me.connected ? 'Google connected' : 'No account connected';
}

function dataLine(s: GoogleStatus | undefined, failed: boolean): string {
  if (!s) return failed ? 'Export, recent changes' : WAIT;
  const last = s.household.last_backup;
  if (!s.available || !s.household.connected || !last) return 'Export, recent changes';
  return last.ok ? `Backed up ${ago(last.at)}` : 'Last backup failed';
}

/** The parts of a line that have loaded; blank until the first has, `none` when there is nothing to say. */
const line = (parts: (string | null | undefined)[], none: string) => parts.filter(Boolean).join(', ') || (parts.some((p) => p === undefined) ? WAIT : none);

export function Index({
  household: h,
  me,
  status,
  statusFailed,
  path,
}: {
  household: HouseholdResponse | undefined;
  me: Member | undefined;
  status: GoogleStatus | undefined;
  statusFailed: boolean;
  /** the page shown beside it, or null when the index is the whole screen */
  path: string | null;
}) {
  const invites = useQuery<PendingInvites>(INVITES, { poll: false });
  const pantry = useQuery<PantryResponse>(PANTRY, { poll: false });
  const devices = useQuery<DevicesResponse>(DEVICES, { poll: false });
  const apps = useQuery<McpTokensResponse>(MCP_TOKENS, { poll: false });
  const phoneRecipes = useQuery<ImportTokenStatus>(IMPORT_TOKEN, { poll: false });
  const { leaving, signOut } = useSignOut();
  const at = path ? rowOf(path) : null;
  const isDemo = !!demo.value;
  const cards = isDemo ? [] : extraSettingsCards();
  const failed = (q: { error: { value: unknown } }) => (q.error.value ? null : undefined);

  const pending = invites.data.value?.invites.length;
  const staples = pantry.data.value?.items.length;
  const connected = apps.data.value ? [...apps.data.value.apps, ...apps.data.value.tokens].map((a) => a.name).join(', ') : failed(apps);
  const recipes = phoneRecipes.data.value ? (phoneRecipes.data.value.exists ? 'iPhone recipes' : '') : failed(phoneRecipes);

  const row = pageRow(at);

  return (
    <Searchable viewer="adult" hasGoogle={status?.available !== false} isDemo={isDemo}>
          <Group title="You" level={2}>
            <LinkRow
              href="/settings/profile"
              lead={me ? <Avatar member={me} size="sm" /> : 'users'}
              title="Profile"
              sub={me ? `${me.name}, colour` : WAIT}
              current={at === '/settings/profile'}
              onPointerDown={() => void preload(pageAt('/settings/profile')!.load).catch(() => undefined)}
            />
            {isDemo ? null : (
              <>
                {row('/settings/sync', 'refresh-cw', syncLine(status, statusFailed))}
                {row('/settings/apps', 'plug', line([connected, recipes], 'Assistants, iPhone recipes'))}
                {row('/settings/notifications', 'alarm-clock', 'Alerts, reminders, devices')}
              </>
            )}
          </Group>
          <Group title="Family" level={2}>
            {row('/settings/people', 'users', line([h && many(h.members.length, 'member'), pending ? many(pending, 'invitation') : null], WAIT))}
            {row('/settings/family', 'house', isDemo ? 'Name, time zone' : 'Name, time zone, weather')}
            {row('/settings/navigation', 'menu', h?.nav?.hidden.length ? `${h.nav.hidden.length} hidden` : 'Side bar order')}
            {row('/settings/meals', 'utensils', line(['Meal times', staples ? many(staples, 'pantry staple') : null], WAIT))}
            {row('/settings/devices', 'smartphone', line([devices.data.value ? `${devices.data.value.devices.length} signed in` : failed(devices)], 'Signed-in devices'))}
          </Group>
          <Group title="Household account" level={2}>
            {cards.map((c) => (
              <LinkRow key={c.id} href={cardPath(c.id)} lead={c.icon ?? 'settings'} title={c.label} sub={c.summary ? <Summary card={c} /> : undefined} current={at === cardPath(c.id)} />
            ))}
            {row('/settings/data', 'database', isDemo ? 'Recent changes' : dataLine(status, statusFailed))}
          </Group>
          <Group>
            <ActionRow icon="log-out" label="Sign out" loading={leaving} onClick={() => void signOut()} />
          </Group>
    </Searchable>
  );
}

/** A frame's (or a kid phone's) index: its own settings, and the family-safe pages while the family allows them. */
export function FrameIndex({ household: h, family, path }: { household: HouseholdResponse | undefined; family: boolean; path: string | null }) {
  const pantry = useQuery<PantryResponse>(PANTRY, { poll: false });
  const staples = pantry.data.value?.items.length;
  const row = pageRow(path ? rowOf(path) : null);
  return (
    <Searchable viewer={family ? 'frame' : 'own'} hasGoogle={false} isDemo={!!demo.value}>
      <Group title="Device" level={2}>
        {row('/settings/frame', 'monitor', 'Screen, sleep, brightness')}
      </Group>
      {family ? (
        <Group title="Family" level={2}>
          {row('/settings/people', 'users', line([h && many(h.members.length, 'member')], WAIT))}
          {row('/settings/family', 'house', demo.value ? 'Name, time zone' : 'Name, time zone, weather')}
          {row('/settings/navigation', 'menu', h?.nav?.hidden.length ? `${h.nav.hidden.length} hidden` : 'Side bar order')}
          {row('/settings/meals', 'utensils', line(['Meal times', staples ? many(staples, 'pantry staple') : null], WAIT))}
        </Group>
      ) : null}
    </Searchable>
  );
}

/** A page's row in the index, marked when it (or a page inside it) is open. */
const pageRow = (at: string | null) => (to: string, lead: string, sub: string) => {
  const page = pageAt(to)!;
  return <LinkRow href={to} lead={lead} title={page.title} sub={sub} current={at === to} onPointerDown={() => void preload(page.load).catch(() => undefined)} />;
};

/** The index under its search field: the groups, or what the search finds. */
function Searchable({ viewer, hasGoogle, isDemo, children }: { viewer: Viewer; hasGoogle: boolean; isDemo: boolean; children: ComponentChildren }) {
  const [text, setText] = useState('');
  // choosing a result (a link) ends the search
  useEffect(() => setText(''), [current.value.path]);
  const hits = findSettings(text, hasGoogle, isDemo, viewer);
  return (
    <nav class={styles.index} aria-label="Settings">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (hits[0]) navigate(hits[0].path);
        }}
      >
        <SearchField aria-label="Search settings" placeholder="Search settings" autoComplete="off" enterKeyHint="go" value={text} onValue={setText} />
      </form>
      {text.trim() ? (
        <Group title="Results" level={2}>
          {hits.length ? hits.map((hit) => <LinkRow key={`${hit.path} ${hit.label}`} href={hit.path} title={hit.label} sub={hit.page} />) : <Nothing>Nothing matches. Try “{viewer === 'adult' ? 'calendar' : 'screen'}” or “{viewer === 'own' ? 'sleep' : 'pantry'}”.</Nothing>}
        </Group>
      ) : (
        children
      )}
    </nav>
  );
}

/** A product row's second line, from its own code. */
function Summary({ card }: { card: SettingsCard }) {
  const [Line, setLine] = useState<ComponentType | null>(null);
  useEffect(() => {
    let live = true;
    // the row works without its line
    card.summary!().then((m) => live && setLine(() => m.default), () => undefined);
    return () => {
      live = false;
    };
  }, [card]);
  return Line ? <Line /> : <>{WAIT}</>;
}
