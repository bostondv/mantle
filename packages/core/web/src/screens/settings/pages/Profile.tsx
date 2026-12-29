// Profile: your name and colour (the same as your chip everywhere), and leaving the household.
import { useState } from 'preact/hooks';
import { Avatar, confirmSheet, personVars, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { failure, saveMember } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, ColourRow, FieldRow, Group, Row } from '../rows.tsx';
import { COLOURS } from '../sheets/MemberSheets.tsx';

const SWATCHES = COLOURS.map(([hex, name]) => ({ value: hex, name, hex }));

export default function Profile({ household, me: mine, isPrimary }: PageProps) {
  const me = mine!; // an adult's page: a frame never gets it
  const [busy, setBusy] = useState(false);

  async function leave() {
    const ok = await confirmSheet({
      title: `Leave ${household.name}?`,
      body: 'You are signed out here and can’t see the family’s calendar, lists or chores until someone invites you back. Nothing is deleted.',
      confirmLabel: 'Leave',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.post('/api/household/leave');
      location.href = '/signin';
    } catch (err) {
      toast(failure(err), { kind: 'error' });
      setBusy(false);
    }
  }

  return (
    <>
      <Group>
        <Row lead={<Avatar member={me} size="sm" />} title={me.name} sub={me.email} />
        <FieldRow title="Your name" value={me.name} maxLength={40} onSave={(name) => saveMember(me.id, { name }, 'Name saved')} />
        <ColourRow title="Colour" value={personVars(me.color)['--c']} colours={SWATCHES} onValue={(color) => void saveMember(me.id, { color }, 'Colour saved')} />
      </Group>
      <Group
        title="Leaving"
        note={
          isPrimary ? (
            <>
              You’re the primary member. Hand that role to another adult in <a href="/settings/people">People</a> first.
            </>
          ) : (
            'Use this only when you no longer belong to this family.'
          )
        }
      >
        <ActionRow icon="log-out" label="Leave the household" danger disabled={isPrimary} loading={busy} onClick={() => void leave()} />
      </Group>
    </>
  );
}
