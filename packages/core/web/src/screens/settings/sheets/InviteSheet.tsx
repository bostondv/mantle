// Makes an invitation link (Settings > Household): for a new adult, or for a listed adult who has no email yet. The Worker keeps
// only a hash of the link, so the sheet shows it once, with a copy button, and says when it ends.
import { useState } from 'preact/hooks';
import type { HouseholdResponse } from '@fd/shared';
import { Button, Segmented, Select, Sheet, TextField, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { shortDate } from '../../../shell/format.ts';
import { failure, INVITES } from '../common.ts';
import styles from '../Settings.module.css';

/** The colours the Worker accepts for a new member's invitation (household/create.ts MEMBER_COLOURS), in palette order. */
export const INVITE_COLOURS: [string, string][] = [
  ['#3D74F2', 'Blue'], ['#E2508F', 'Pink'], ['#1FA36E', 'Green'], ['#F0A01A', 'Amber'], ['#7C5CFA', 'Violet'],
  ['#E4572E', 'Red'], ['#2AAFC2', 'Teal'], ['#8C6A4F', 'Brown'], ['#64748B', 'Slate'],
];

export interface MadeInvite {
  url: string;
  expires_at: number;
}

export function InviteSheet({
  household,
  close,
  onMade,
}: {
  household: HouseholdResponse;
  close: () => void;
  /** after a link is made: the pending list reloads */
  onMade: () => void;
}) {
  // an adult already listed who has no email yet can be invited too (a kid never signs in)
  const listed = household.members.filter((m) => !m.kid && !m.email);
  const [who, setWho] = useState<'new' | 'listed'>('new');
  const [name, setName] = useState('');
  const [color, setColor] = useState(INVITE_COLOURS[0]![0]);
  const [memberId, setMemberId] = useState(listed[0]?.id ?? '');
  const [made, setMade] = useState<MadeInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function make() {
    if (who === 'new' && !name.trim()) return setError('Give them a name.');
    setBusy(true);
    setError(null);
    try {
      const body = who === 'listed' ? { member_id: memberId } : { name: name.trim(), color };
      setMade(await api.post<MadeInvite>(INVITES, body));
      onMade();
    } catch (err) {
      setError(failure(err));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.url);
      toast('Link copied');
    } catch {
      toast('Couldn’t copy it. Select the link and copy it by hand.', { kind: 'error' });
    }
  }

  return (
    <Sheet
      title="Invite someone"
      onClose={close}
      footer={
        made ? (
          <Button size="lg" variant="primary" onClick={close}>
            Done
          </Button>
        ) : (
          <>
            <Button size="lg" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button size="lg" variant="primary" disabled={who === 'listed' && !memberId} loading={busy} onClick={() => void make()}>
              Make link
            </Button>
          </>
        )
      }
    >
      {made ? (
        <div class={styles.form}>
          <p class={styles.sheetBody}>Send this link to them. It joins them to the household when they open it, and it ends on {shortDate(made.expires_at)}.</p>
          <input
            class={styles.linkBox}
            readOnly
            aria-label="Invitation link"
            value={made.url}
            onFocus={(e) => e.currentTarget.select()}
          />
          <div class={styles.actions}>
            <span class={styles.hint}>You won’t see the link again after this.</span>
            <Button variant="secondary" icon="copy" onClick={() => void copy()}>
              Copy link
            </Button>
          </div>
        </div>
      ) : (
        <div class={styles.form}>
          {listed.length ? (
            <div class={styles.field}>
              <span class={styles.label}>Who is it for?</span>
              <Segmented
                label="Who is it for?"
                options={[
                  { value: 'new', label: 'Someone new' },
                  { value: 'listed', label: 'Already listed' },
                ]}
                value={who}
                onChange={(v) => setWho(v as 'new' | 'listed')}
              />
            </div>
          ) : null}
          {who === 'listed' ? (
            <Select
              label="Person"
              value={memberId}
              hint="An adult who is listed but has no email yet."
              onValue={setMemberId}
              options={listed.map((m) => ({ value: m.id, label: m.name }))}
            />
          ) : (
            <>
              <TextField label="Name" value={name} maxLength={40} autoFocus onValue={setName} />
              <div class={styles.field}>
                <span class={styles.label}>Colour</span>
                <div class={styles.swatches} role="group" aria-label="Colour">
                  {INVITE_COLOURS.map(([hex, label]) => (
                    <button
                      type="button"
                      key={hex}
                      class={`${styles.swatch}${hex === color ? ` ${styles.on}` : ''}`}
                      style={{ background: hex }}
                      title={label}
                      aria-label={label}
                      aria-pressed={hex === color}
                      onClick={() => setColor(hex)}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
          <p class={styles.hint}>They sign in with the link. Nothing changes for the household until they do.</p>
          {error ? (
            <p class={styles.err} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
