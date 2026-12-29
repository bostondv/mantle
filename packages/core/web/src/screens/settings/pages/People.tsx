// People: the members (add, edit, archive), the invitations that are waiting, and who the primary member is.
import { useState } from 'preact/hooks';
import type { GoogleCalendarsResponse, Member } from '@fd/shared';
import { Avatar, Button, confirmSheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { useQuery } from '../../../data.ts';
import { shortDate } from '../../../shell/format.ts';
import { demo } from '../../../layout.ts';
import { calendarsOf, failure, INVITES, isAdult, reloadHousehold, useGoogleQuery, type PendingInvite, type PendingInvites } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ActionRow, FailedRow, Group, LoadingRows, OpenRow, Row, Tag, Value } from '../rows.tsx';
import { InviteSheet } from '../sheets/InviteSheet.tsx';
import { AddMemberSheet, ArchiveMemberSheet, EditMemberSheet } from '../sheets/MemberSheets.tsx';
import { TransferSheet } from '../sheets/TransferSheet.tsx';

/** '1984-10-20' -> 'Oct 20' (the year is on the calendar as their age). */
const birthdayShort = (iso: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`)).replace(' ', '\u00a0');

export default function People({ household, me, isPrimary, primaryName, connected, frame }: PageProps) {
  const [open, setOpen] = useState<{ sheet: 'edit' | 'archive'; member: Member } | 'add' | 'transfer' | null>(null);
  const close = () => setOpen(null);
  const saved = () => void reloadHousehold();
  const primary = household.primaryMember;
  // a kid's calendar is read through the primary's connection (?member=primary): only the primary sees that list
  const calendars = useGoogleQuery<GoogleCalendarsResponse>(calendarsOf(primary), isPrimary && !frame ? connected : false);
  const adults = household.members.filter((m) => m.id !== me?.id && isAdult(m));

  const about = (m: Member) =>
    [m.id === me?.id && 'You', !frame && m.id === primary && 'Primary member', m.birthday && birthdayShort(m.birthday), !frame && m.stars && 'Stars on'].filter(Boolean).join(' · ') || undefined;

  return (
    <>
      <Group title="Members">
        {household.members.map((m) => (
          <OpenRow key={m.id} lead={<Avatar member={m} size="sm" />} title={m.name} sub={about(m)} onClick={() => setOpen({ sheet: 'edit', member: m })}>
            {frame ? null : <Tag good={!!m.email}>{m.email ? 'Signs in' : m.kid ? 'Profile only' : 'No sign-in'}</Tag>}
          </OpenRow>
        ))}
        <ActionRow icon="plus" label={frame ? 'Add a kid' : 'Add a person'} onClick={() => setOpen('add')} />
      </Group>
      {demo.value || frame ? null : <Invitations {...{ household }} />}
      {frame ? null : (
        <Group title="Primary member" note="Their account runs the family calendar, meals on it, shared chores and backups.">
          {isPrimary ? (
            <OpenRow lead="star" title={me!.name} sub={adults.length ? 'Hand the role to another adult' : 'Another adult has to sign in before you can hand it over'} disabled={!adults.length} onClick={() => setOpen('transfer')} />
          ) : (
            <Row lead="star" title={primaryName}>
              <Value>Only they can hand it over</Value>
            </Row>
          )}
        </Group>
      )}

      {open === 'add' ? <AddMemberSheet used={household.members.map((m) => m.color)} close={close} onSaved={saved} familyOnly={frame} /> : null}
      {open === 'transfer' ? <TransferSheet adults={adults} current={me!} close={close} /> : null}
      {open && typeof open === 'object' ? (
        open.sheet === 'edit' ? (
          <EditMemberSheet
            member={open.member}
            isSelf={open.member.id === me?.id}
            familyOnly={frame}
            isPrimary={isPrimary}
            primaryId={primary}
            connected={connected}
            calendars={calendars}
            close={close}
            onSaved={saved}
            onArchive={() => setOpen({ sheet: 'archive', member: open.member })}
          />
        ) : (
          <ArchiveMemberSheet member={open.member} isSelf={open.member.id === me?.id} close={close} onDone={saved} />
        )
      ) : null}
    </>
  );
}

/** Who each invitation link is for and when it ends. The link itself is never listed again (the Worker keeps only its hash). */
function Invitations({ household }: Pick<PageProps, 'household'>) {
  const q = useQuery<PendingInvites>(INVITES, { poll: false });
  const [making, setMaking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const names = new Map(household.members.map((m) => [m.id, m.name]));
  const list = q.data.value?.invites;
  const who = (inv: PendingInvite) => (inv.new_member ? (inv.name ?? 'Someone new') : (names.get(inv.member_id) ?? 'A listed adult'));

  async function revoke(inv: PendingInvite) {
    const ok = await confirmSheet({ title: `Revoke the link for ${who(inv)}?`, body: 'The link stops working. You can make a new one at any time.', confirmLabel: 'Revoke' });
    if (!ok) return;
    setBusyId(inv.id);
    try {
      await api.del(`${INVITES}/${encodeURIComponent(inv.id)}`);
      toast('Link revoked');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusyId(null);
      await q.refresh();
    }
  }

  return (
    <Group title="Invitations" note="An adult joins with a link. Each link ends after a week.">
      {list ? (
        list.map((inv) => (
          <Row key={inv.id} lead="mail" title={who(inv)} sub={`Link ends ${shortDate(inv.expires_at)}`}>
            <Button size="sm" aria-label={`Revoke ${who(inv)}`} disabled={busyId !== null} loading={busyId === inv.id} onClick={() => void revoke(inv)}>
              Revoke
            </Button>
          </Row>
        ))
      ) : q.error.value ? (
        <FailedRow what="invitations" retry={() => void q.refresh()} />
      ) : (
        <LoadingRows n={1} />
      )}
      <ActionRow icon="user-plus" label="Invite someone" onClick={() => setMaking(true)} />
      {making ? <InviteSheet household={household} close={() => setMaking(false)} onMade={() => void q.refresh()} /> : null}
    </Group>
  );
}
