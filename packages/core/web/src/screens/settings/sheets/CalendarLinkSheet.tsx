// Add or edit a subscribed link (Settings > Calendars). A new address is read at once by the Worker, and an edit sends only what
// changed. An address is a secret: it is never shown back (the list shows its masked form), so an empty field keeps the one on file.
import { useState } from 'preact/hooks';
import type { CalendarSubscription, CreateSubscriptionRequest, Member, PatchSubscriptionRequest } from '@fd/shared';
import { Button, Sheet, TextField, confirmSheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { failure, linkProblem, SUBSCRIPTIONS } from '../common.ts';
import styles from '../Settings.module.css';
import { COLOURS } from './MemberSheets.tsx';

/** The colour a link takes when none is picked: the household's own (the Worker's default, null). */
const AUTOMATIC = null;
const LINK = /^(https?|webcal):\/\/\S+$/i;

export function CalendarLinkSheet({
  subscription,
  members,
  close,
  onSaved,
}: {
  /** null to add a link; the link to edit */
  subscription: CalendarSubscription | null;
  members: Member[];
  close: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(subscription?.name ?? '');
  const [url, setUrl] = useState('');
  const [color, setColor] = useState<string | null>(subscription?.color ?? AUTOMATIC);
  const [picked, setPicked] = useState<string[]>(subscription?.member_ids ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);

  const trimmed = name.trim();
  const address = url.trim();
  const ids = (list: string[]) => [...list].sort().join();
  const changed = subscription
    ? trimmed !== subscription.name || !!address || color !== subscription.color || ids(picked) !== ids(subscription.member_ids)
    : true;

  async function save() {
    if (!trimmed) return setError('Give the calendar a name.');
    if (!subscription && !address) return setError('Paste the calendar’s link.');
    if (address && !LINK.test(address)) return setError('A calendar link starts with https:// or webcal://.');
    setBusy('save');
    setError(null);
    try {
      if (subscription) {
        const body: PatchSubscriptionRequest = {};
        if (trimmed !== subscription.name) body.name = trimmed;
        if (address) body.url = address;
        if (color !== subscription.color) body.color = color;
        if (ids(picked) !== ids(subscription.member_ids)) body.member_ids = picked;
        const saved = await api.patch<CalendarSubscription>(`${SUBSCRIPTIONS}/${encodeURIComponent(subscription.id)}`, body);
        if (saved.last_error) toast(`${saved.name} saved, but ${linkProblem(saved.last_error).toLowerCase()}`, { kind: 'error' });
        else toast('Calendar saved');
      } else {
        const body: CreateSubscriptionRequest = { name: trimmed, url: address, color, member_ids: picked };
        const made = await api.post<CalendarSubscription>(SUBSCRIPTIONS, body);
        if (made.last_error) toast(`${made.name} added, but ${linkProblem(made.last_error).toLowerCase()}`, { kind: 'error' });
        else toast(`Added ${made.name}`);
      }
      onSaved();
      close();
    } catch (err) {
      setError(failure(err));
      setBusy(null);
    }
  }

  async function remove() {
    if (!subscription) return;
    const ok = await confirmSheet({
      title: `Remove ${subscription.name}?`,
      body: 'Its events stop showing in Mantle. The calendar it came from is not changed.',
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    setBusy('remove');
    try {
      await api.del(`${SUBSCRIPTIONS}/${encodeURIComponent(subscription.id)}`);
      toast(`Removed ${subscription.name}`);
      onSaved();
      close();
    } catch (err) {
      setError(failure(err));
      setBusy(null);
    }
  }

  const toggle = (id: string, on: boolean) => setPicked((cur) => (on ? [...cur, id] : cur.filter((x) => x !== id)));

  return (
    <Sheet
      title={subscription ? 'Edit calendar link' : 'Add calendar by link'}
      onClose={close}
      footer={
        <>
          {subscription ? (
            <Button size="lg" variant="danger" disabled={busy !== null} loading={busy === 'remove'} onClick={() => void remove()}>
              Remove
            </Button>
          ) : (
            <span />
          )}
          <span class={styles.end}>
            <Button size="lg" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button size="lg" variant="primary" disabled={busy !== null || !changed} loading={busy === 'save'} onClick={() => void save()}>
              {subscription ? 'Save' : 'Add'}
            </Button>
          </span>
        </>
      }
    >
      <div class={styles.form}>
        <TextField label="Name" value={name} maxLength={60} autoFocus={!subscription} hint="Shows on the calendar, like School or Under-9s." onValue={setName} />
        <TextField
          label="Calendar link"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellcheck={false}
          maxLength={2000}
          value={url}
          placeholder={subscription ? 'Leave empty to keep the link on file' : 'https://… or webcal://…'}
          hint={subscription ? 'The address is kept private. Paste a new one only to replace it.' : 'The shared .ics address from the other app. It stays private.'}
          onValue={setUrl}
        />
        <div class={styles.field}>
          <span class={styles.label}>Colour</span>
          <div class={styles.swatches} role="group" aria-label="Colour">
            <button
              type="button"
              class={`${styles.swatch}${color === AUTOMATIC ? ` ${styles.on}` : ''}`}
              style={{ background: 'var(--surface-2)', boxShadow: 'inset 0 0 0 2px var(--line)' }}
              title="Automatic"
              aria-label="Automatic"
              aria-pressed={color === AUTOMATIC}
              onClick={() => setColor(AUTOMATIC)}
            />
            {COLOURS.map(([hex, label]) => (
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
        <fieldset class={styles.slots}>
          <legend>Shows as</legend>
          {members.map((m) => (
            <label class={styles.check} key={m.id}>
              <input type="checkbox" checked={picked.includes(m.id)} onChange={(e) => toggle(m.id, e.currentTarget.checked)} />
              {m.name}
            </label>
          ))}
          <p class={styles.hint}>Its events take these people’s colours. Leave them all off to show them in the link’s colour.</p>
        </fieldset>
        {error ? (
          <p class={styles.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
