import { useEffect, useState } from 'preact/hooks';
import type { HouseholdResponse, PairApproveRequest, PairPreviewResponse, SessionKind } from '@fd/shared';
import { Button, TextField } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { now } from '../../clock.ts';
import { useQuery } from '../../data.ts';
import { session } from '../../layout.ts';
import { current, navigate } from '../../router.ts';
import styles from './PairApprove.module.css';

const ago = (ts: number) => {
  const m = Math.max(0, Math.round((now() - ts) / 60_000));
  return m < 1 ? 'just now' : m === 1 ? '1 min ago' : `${m} min ago`;
};
const clockTime = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * Approve a new device (plan section 1). Opened from its QR code (?code=123456) or typed in by hand. The choice is
 * a phone or laptop signed in as this member (30 days), or a shared frame with a name (1 year). The new device's
 * code decides which one starts selected.
 */
export default function PairApprove() {
  const [code, setCode] = useState((current.value.query.get('code') ?? '').replace(/\D/g, '').slice(0, 6));
  const [preview, setPreview] = useState<PairPreviewResponse | null>(null);
  const [kind, setKind] = useState<SessionKind>('frame');
  const [name, setName] = useState('Kitchen frame');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SessionKind | null>(null);
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const approver = household.data.value?.members.find((m) => m.id === session.value?.member_id);

  useEffect(() => {
    setPreview(null);
    if (code.length !== 6) return;
    let live = true;
    api
      .getData<PairPreviewResponse>(`/api/auth/pair/preview?code=${code}`)
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setKind(p.default_kind);
        setError('');
      })
      .catch((e: unknown) => {
        if (!live) return;
        setError(e instanceof ApiError && e.status === 429 ? 'Too many tries. Wait a minute.' : 'That code is not waiting for approval. Check the other device for a fresh one.');
      });
    return () => {
      live = false;
    };
  }, [code]);

  const approve = async () => {
    setBusy(true);
    setError('');
    try {
      const body: PairApproveRequest = kind === 'phone' ? { code, kind: 'phone' } : { code, kind: 'frame', device_name: name.trim() };
      await api.post('/api/auth/pair/approve', body);
      setDone(kind);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'That code expired. Check the other device for a fresh one.' : 'Could not approve. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <section class={`${styles.wrap} ${styles.done}`}>
        <h1 class={styles.h}>{done === 'frame' ? 'Frame approved' : 'Device approved'}</h1>
        <p class={styles.lead}>
          {done === 'frame' ? `${name} will finish setting up in a few seconds.` : 'The other device will finish signing in in a few seconds.'}
        </p>
        <div class={styles.go}>
          <Button variant="primary" onClick={() => navigate('/')}>
            Done
          </Button>
        </div>
      </section>
    );
  }

  const choice = (value: SessionKind, label: string) => (
    <label class={`${styles.choice} ${kind === value ? styles.on : ''}`}>
      <input type="radio" name="device-kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
      <span>{label}</span>
    </label>
  );

  return (
    <section class={styles.wrap}>
      <h1 class={styles.h}>Approve a device</h1>
      <p class={styles.lead}>Type the code shown on the other device.</p>
      <input
        class={styles.otp}
        inputMode="numeric"
        autocomplete="one-time-code"
        maxLength={6}
        placeholder="000000"
        aria-label="Frame code"
        value={code}
        onInput={(e) => setCode((e.currentTarget as HTMLInputElement).value.replace(/\D/g, '').slice(0, 6))}
      />
      {preview && (
        <>
          <fieldset class={styles.choices}>
            <legend class={styles.k}>This device is</legend>
            {choice('phone', `Phone or laptop for ${approver?.name ?? 'you'}`)}
            {choice('frame', 'Shared frame')}
          </fieldset>
          {kind === 'frame' && (
            <div class={styles.name}>
              <TextField id="pair-name" label="Name this frame" value={name} maxLength={40} onValue={setName} />
            </div>
          )}
          <div class={styles.details}>
            <div class={styles.row}>
              <span class={styles.k}>Device</span>
              <span>{preview.user_agent ?? 'Unknown'}</span>
            </div>
            <div class={styles.row}>
              <span class={styles.k}>Near</span>
              <span>{preview.approx_location ?? 'Unknown'}</span>
            </div>
            <div class={styles.row}>
              <span class={styles.k}>Requested</span>
              <span>
                {clockTime(preview.created_at)} · {ago(preview.created_at)}
              </span>
            </div>
          </div>
        </>
      )}
      <div class={styles.warn}>
        {kind === 'phone' ? "Only approve if the device is yours and you're the one signing it in." : "Only approve if you're standing at this frame and set it up yourself."}
      </div>
      <p class={styles.err} role="alert">
        {error}
      </p>
      <div class={styles.go}>
        <Button variant="primary" size="lg" block disabled={!preview || (kind === 'frame' && !name.trim())} loading={busy} onClick={approve}>
          {kind === 'phone' ? 'Approve for 30 days' : 'Approve for 1 year'}
        </Button>
      </div>
    </section>
  );
}
