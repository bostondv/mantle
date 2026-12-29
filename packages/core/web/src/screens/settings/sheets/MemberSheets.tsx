// Dialogs for the household members in Settings: add a person, edit one, archive one. Opened from pages/People.tsx (not
// registered in sheets.ts). Each one calls its API and reports back through onSaved/onDone; errors stay in the sheet.
import { useState } from 'preact/hooks';
import type { CreateMemberRequest, GoogleCalendarsResponse, Member, PatchMemberRequest } from '@fd/shared';
import { Button, Segmented, Select, Sheet, Skeleton, TextField, Toggle, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { today } from '../../../clock.ts';
import type { Query } from '../../../data.ts';
import { demo } from '../../../layout.ts';
import { failure } from '../common.ts';
import styles from './MemberSheets.module.css';

/** The palette: the mock's five person colours, then four more. Any '#RRGGBB' is accepted by the Worker. */
export const COLOURS: [string, string][] = [
  ['#2F67D8', 'Blue'], ['#BF3970', 'Pink'], ['#1C8E60', 'Green'], ['#DC8A14', 'Amber'], ['#6E52D9', 'Violet'],
  ['#E4572E', 'Red'], ['#2AAFC2', 'Teal'], ['#8C6A4F', 'Brown'], ['#64748B', 'Slate'],
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KINDS = [
  { value: 'adult', label: 'Adult' },
  { value: 'kid', label: 'Kid' },
];


interface Draft {
  name: string;
  color: string;
  kid: boolean;
  email: string;
  stars: boolean;
  /** 'YYYY-MM-DD' or '' for none */
  birthday: string;
}

/** Why a birthday can't be saved, or undefined. Empty is fine (no birthday). */
export function birthdayProblem(value: string): string | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Enter a full date, like 1984-10-20.';
  return value > today() ? 'A birthday can’t be in the future.' : undefined;
}

function Colours({ value, onValue }: { value: string; onValue: (colour: string) => void }) {
  return (
    <div class={styles.swatches} role="group" aria-label="Colour">
      {COLOURS.map(([hex, label]) => (
        <button
          type="button"
          key={hex}
          class={`${styles.swatch}${hex === value ? ` ${styles.on}` : ''}`}
          style={{ background: hex }}
          title={label}
          aria-label={label}
          aria-pressed={hex === value}
          onClick={() => onValue(hex)}
        />
      ))}
    </div>
  );
}

/** `familyOnly` (a frame): name, colour and birthday, which is all the Worker takes from one. */
function Fields({ draft, set, emailError, emailHint, familyOnly }: { draft: Draft; set: (patch: Partial<Draft>) => void; emailError?: string; emailHint?: string; familyOnly: boolean }) {
  return (
    <div class={styles.fields}>
      <TextField label="Name" value={draft.name} maxLength={40} autoFocus onValue={(name) => set({ name })} />
      <div class={styles.field}>
        <span class={styles.label}>Colour</span>
        <Colours value={draft.color} onValue={(color) => set({ color })} />
      </div>
      {/* a demo takes no email addresses, so nobody can be added as, or turned into, an adult */}
      {demo.value || familyOnly ? null : (
        <div class={styles.field}>
          <span class={styles.label}>Kind</span>
          <Segmented label="Kind" options={KINDS} value={draft.kid ? 'kid' : 'adult'} onChange={(v) => set({ kid: v === 'kid' })} />
        </div>
      )}
      {familyOnly ? null : draft.kid ? (
        <div class={styles.toggle}>
          <span>Earns and spends stars</span>
          <Toggle label="Earns and spends stars" checked={draft.stars} onChange={(stars) => set({ stars })} />
        </div>
      ) : demo.value ? null : (
        <TextField
          label="Email to sign in"
          type="email"
          inputMode="email"
          autoComplete="off"
          maxLength={254}
          value={draft.email}
          error={emailError}
          hint={emailHint ?? 'They sign in with Google or an emailed code.'}
          onValue={(email) => set({ email })}
        />
      )}
      <div class={styles.field}>
        <TextField
          label="Birthday"
          type="date"
          max={today()}
          value={draft.birthday}
          error={birthdayProblem(draft.birthday)}
          hint="Optional. Shows on the calendar and on Today."
          onValue={(birthday) => set({ birthday })}
        />
        {draft.birthday ? (
          <Button size="sm" variant="ghost" class={styles.clear} onClick={() => set({ birthday: '' })}>
            Clear birthday
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Adds a kid or an adult. An adult needs an email to sign in; a kid never has one. */
export function AddMemberSheet({ used, close, onSaved, familyOnly = false }: { used: string[]; close: () => void; onSaved: () => void; familyOnly?: boolean }) {
  const [draft, setDraft] = useState<Draft>({
    name: '',
    color: COLOURS.find(([hex]) => !used.includes(hex))?.[0] ?? COLOURS[0]![0],
    kid: familyOnly || !!demo.value,
    email: '',
    stars: true,
    birthday: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const email = draft.email.trim().toLowerCase();
  const emailError = !draft.kid && email && !EMAIL.test(email) ? 'Enter a full email address, like name@example.com.' : undefined;

  async function save() {
    const name = draft.name.trim();
    if (!name) return setError('Give them a name.');
    if (!draft.kid && !EMAIL.test(email)) return setError('An adult needs an email to sign in.');
    const birthdayError = birthdayProblem(draft.birthday);
    if (birthdayError) return setError(birthdayError);
    const base: CreateMemberRequest = draft.kid
      ? { name, color: draft.color, kid: true, ...(familyOnly ? {} : { stars: draft.stars }) }
      : { name, color: draft.color, kid: false, email, stars: false };
    const body: CreateMemberRequest = draft.birthday ? { ...base, birthday: draft.birthday } : base;
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/household/members', body);
      toast(`Added ${name}`);
      onSaved();
      close();
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={familyOnly ? 'Add a kid' : 'Add a person'}
      onClose={close}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="primary" onClick={() => void save()} loading={busy}>
            Add
          </Button>
        </>
      }
    >
      <Fields draft={draft} set={(patch) => setDraft({ ...draft, ...patch })} emailError={emailError} familyOnly={familyOnly} />
      {error ? <p class={styles.err} role="alert">{error}</p> : null}
    </Sheet>
  );
}

/**
 * A kid's calendar, from the primary's Google account (the primary's own list, read with ?member=<primary>). Only the primary
 * can set it. Mounted only when Google is connected; `connected` undefined while the Google status loads.
 */
function CalendarChoice({
  value,
  connected,
  calendars,
  onValue,
}: {
  value: string;
  connected: boolean | undefined;
  calendars: Query<GoogleCalendarsResponse | undefined>;
  onValue: (calendar: string) => void;
}) {
  if (connected === undefined) return <Skeleton height={48} radius={12} />;
  if (!connected) return <p class={styles.body}>Connect Google in Settings to give them a calendar.</p>;
  const list = calendars.data.value?.calendars;
  if (!list) return calendars.error.value ? <p class={styles.err}>Couldn’t load your Google calendars.</p> : <Skeleton height={48} radius={12} />;
  const options = [{ value: '', label: 'None' }, ...list.map((c) => ({ value: c.id, label: c.primary ? `${c.title} (primary)` : c.title }))];
  if (value && !options.some((o) => o.value === value)) options.push({ value, label: value });
  return <Select label="Google calendar" value={value} hint="From your Google account. They keep it when you change them." onValue={onValue} options={options} />;
}

/**
 * Edits one member. Only changed fields are sent. Removing or changing an adult's email signs them out everywhere;
 * when that is you, the sheet says so first. A calendar is set here only for a kid by the primary member (through the
 * primary's connection). Your own calendar is set under Sync, and another adult's on their phone.
 */
export function EditMemberSheet({
  member,
  isSelf,
  isPrimary,
  primaryId,
  connected,
  calendars,
  close,
  onSaved,
  onArchive,
  familyOnly,
}: {
  member: Member;
  isSelf: boolean;
  /** the editor is the primary member */
  isPrimary: boolean;
  primaryId: string;
  /** undefined while the Google status loads; false: no calendar choice until Google is connected */
  connected: boolean | undefined;
  /** the primary's calendars (?member=primary), read only when the editor is the primary */
  calendars: Query<GoogleCalendarsResponse | undefined>;
  close: () => void;
  onSaved: () => void;
  onArchive: () => void;
  familyOnly: boolean;
}) {
  const [draft, setDraft] = useState<Draft>({
    name: member.name,
    color: member.color,
    kid: !!member.kid,
    email: member.email ?? '',
    stars: !!member.stars,
    birthday: member.birthday ?? '',
  });
  const [calendar, setCalendar] = useState(member.calendar ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const email = draft.kid ? '' : draft.email.trim().toLowerCase();
  const emailError = email && !EMAIL.test(email) ? 'Enter a full email address, like name@example.com.' : undefined;
  const removed = !!member.email && !email;
  const changed = !!member.email && !!email && email !== member.email.toLowerCase();
  const signsOut = removed || changed;
  const kidCalendar = !isSelf && !!member.kid && isPrimary;

  async function save() {
    const name = draft.name.trim();
    if (!name) return setError('Give them a name.');
    if (emailError) return setError(emailError);
    const birthdayError = birthdayProblem(draft.birthday);
    if (birthdayError) return setError(birthdayError);
    const body: PatchMemberRequest & { calendar_owner?: string | null } = {};
    if (name !== member.name) body.name = name;
    if (draft.color !== member.color) body.color = draft.color;
    if (draft.kid !== !!member.kid) body.kid = draft.kid;
    if ((member.email?.toLowerCase() ?? null) !== (email || null)) body.email = email || null;
    if (draft.kid && draft.stars !== !!member.stars) body.stars = draft.stars;
    // cleared birthday is sent as null
    if ((member.birthday ?? null) !== (draft.birthday || null)) body.birthday = draft.birthday || null;
    if (kidCalendar && calendar !== (member.calendar ?? '')) {
      // the primary's connection reads and writes a kid's calendar
      body.calendar = calendar || null;
      body.calendar_owner = primaryId;
    }
    if (!Object.keys(body).length) return close();
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/api/household/members/${member.id}`, body);
      toast(`Saved ${name}`);
      onSaved();
      close();
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={`Edit ${member.name}`}
      onClose={close}
      footer={
        <>
          {familyOnly ? null : (
            <Button size="lg" variant="ghost" onClick={onArchive}>
              Archive
            </Button>
          )}
          <span class={styles.grow} />
          <Button size="lg" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="primary" onClick={() => void save()} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <Fields
        draft={draft}
        set={(patch) => setDraft({ ...draft, ...patch })}
        emailError={emailError}
        familyOnly={familyOnly}
        emailHint={
          signsOut
            ? `${isSelf ? 'This signs you out too. ' : ''}Changing or removing the email signs ${isSelf ? 'you' : 'them'} out everywhere.`
            : !member.email && !draft.kid
              ? 'No email, so they can’t sign in. Add one to let them.'
              : 'They sign in with Google or an emailed code.'
        }
      />
      {familyOnly ? null : isSelf ? (
        <p class={styles.body}>Your calendar and your Google account are under Sync.</p>
      ) : kidCalendar ? (
        <CalendarChoice value={calendar} connected={connected} calendars={calendars} onValue={setCalendar} />
      ) : (
        <p class={styles.body}>
          {member.kid ? 'Their calendar is set by the primary member.' : 'Their calendar is set by them, on their own phone.'}
        </p>
      )}
      {error ? <p class={styles.err} role="alert">{error}</p> : null}
    </Sheet>
  );
}

/** Archives a member: they leave the household and can't sign in. Their history stays. */
export function ArchiveMemberSheet({ member, isSelf, close, onDone }: { member: Member; isSelf: boolean; close: () => void; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function archive() {
    setBusy(true);
    setError(null);
    try {
      await api.del(`/api/household/members/${member.id}`);
      toast(`Archived ${member.name}`);
      onDone();
      close();
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={`Archive ${member.name}?`}
      onClose={close}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="danger" onClick={() => void archive()} loading={busy}>
            Archive
          </Button>
        </>
      }
    >
      <p class={styles.body}>
        {member.name} leaves the family. Their events, chores and stars stay in the history
        {member.email ? ', and their devices are signed out' : ''}. They can’t sign in again unless you add them back.
        {isSelf ? ' This signs you out too.' : ''}
      </p>
      {error ? <p class={styles.err} role="alert">{error}</p> : null}
    </Sheet>
  );
}
