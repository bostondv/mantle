// Navigation: the order of the side bar's sections and which of them show. Any adult changes it, for the whole family. The monogram,
// Add, Settings and Sleep stay where they are.
import type { NavId, NavSettings } from '@fd/shared';
import { IconButton, Toggle } from '@fd/ui';
import { orderedNav } from '../../../shell/nav.ts';
import { saveHousehold } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, Group, Row } from '../rows.tsx';

export default function Navigation({ household }: PageProps) {
  const items = orderedNav(household.nav);
  const order = items.map((n) => n.id);
  const hidden = household.nav?.hidden ?? [];
  const save = (nav: NavSettings | null) => void saveHousehold({ nav }, { nav: nav ?? undefined }, 'Navigation saved');
  const move = (from: number, to: number) => {
    const next = [...order];
    next.splice(to, 0, ...next.splice(from, 1));
    save({ order: next, hidden });
  };
  const show = (id: NavId, on: boolean) => save({ order, hidden: on ? hidden.filter((h) => h !== id) : [...hidden, id] });
  return (
    <>
      <Group note="For everyone in the family: the side bar on tablets and the wall frame, and the Menu on phones. The phone’s bottom bar stays as it is.">
        {items.map((n, i) => (
          <Row key={n.id} lead={n.icon} title={n.label}>
            <IconButton icon="arrow-up" variant="ghost" aria-label={`Move ${n.label} up`} disabled={i === 0} onClick={() => move(i, i - 1)} />
            <IconButton icon="arrow-down" variant="ghost" aria-label={`Move ${n.label} down`} disabled={i === items.length - 1} onClick={() => move(i, i + 1)} />
            <Toggle label={`Show ${n.label}`} checked={!hidden.includes(n.id)} onChange={(on) => show(n.id, on)} />
          </Row>
        ))}
      </Group>
      {household.nav ? (
        <Group>
          <ActionRow icon="repeat" label="Reset to default" onClick={() => save(null)} />
        </Group>
      ) : null}
    </>
  );
}
