// Dialogs for the Rewards screen: add a reward, bonus or deduct stars, redeem. Opened from Rewards.tsx (not registered
// in sheets.ts). Each one calls its API, refreshes the rewards, toasts and closes.
import { useState } from 'preact/hooks';
import type { Member, Reward } from '@fd/shared';
import { Button, Chip, Segmented, Sheet, TextField, Toggle, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { refresh } from '../../../data.ts';
import { codeOf } from '../request.ts';
import styles from './RewardSheets.module.css';

const MESSAGES: Record<string, string> = {
  insufficient_stars: 'Not enough stars for that.',
  already_redeemed: 'That one has already been redeemed.',
  not_eligible: 'That reward isn’t for this person.',
  not_a_star_member: 'Only kids can earn and spend stars.',
  not_found: 'That reward is no longer there.',
};

export function AddRewardSheet({ kids, close }: { kids: Member[]; close: () => void }) {
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [cost, setCost] = useState('30');
  const [again, setAgain] = useState(true);
  const [who, setWho] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const costN = Number(cost);
  const costOk = Number.isInteger(costN) && costN >= 1 && costN <= 500;

  async function save() {
    if (!name.trim()) return setError('Give the reward a name.');
    if (!costOk) return setError('The cost is 1 to 500 stars.');
    setBusy(true);
    setError(null);
    try {
      // No one picked means everyone who earns stars.
      await api.post('/api/rewards', { name: name.trim(), emoji: emoji.trim() || null, cost: costN, repeatable: again, profile_ids: who });
      await refresh('/api/rewards');
      toast('Reward added');
      close();
    } catch (err) {
      setError(MESSAGES[codeOf(err)] ?? 'Couldn’t add that reward. Try again.');
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Add reward"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void save()} loading={busy}>
            Add reward
          </Button>
        </>
      }
    >
      <div class={styles.stack}>
        <div class={styles.name}>
          <input
            class={styles.emoji}
            aria-label="Emoji"
            value={emoji}
            maxLength={8}
            placeholder="🎁"
            onInput={(e) => setEmoji(e.currentTarget.value)}
          />
          <TextField aria-label="Reward" placeholder="What is it?" maxLength={120} value={name} autoFocus onValue={setName} />
        </div>
        <TextField
          type="number"
          label="Cost in stars"
          min={1}
          max={500}
          value={cost}
          hint={costOk ? '1 to 500 stars' : undefined}
          error={costOk ? undefined : '1 to 500 stars'}
          onValue={setCost}
        />
        <Toggle checked={again} onChange={setAgain} label="Can be redeemed again" />
        <div class={styles.field}>
          <span class={styles.label}>For</span>
          <div class={styles.chips}>
            {kids.map((k) => (
              <Chip key={k.id} member={k} selected={who.includes(k.id)} onClick={() => setWho((w) => (w.includes(k.id) ? w.filter((x) => x !== k.id) : [...w, k.id]))}>
                {k.name}
              </Chip>
            ))}
          </div>
          <span class={styles.hint}>{who.length ? '' : 'Nobody picked: everyone who earns stars.'}</span>
        </div>
        {error ? (
          <p class={styles.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

export function StarsSheet({ kid, balance, close }: { kid: Member; balance: number; close: () => void }) {
  const [mode, setMode] = useState<'bonus' | 'deduct'>('bonus');
  const [amount, setAmount] = useState('5');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const n = Number(amount);
  const valid = Number.isInteger(n) && n >= 1 && n <= 1000;
  const short = mode === 'deduct' && valid && n > balance;

  async function save() {
    if (!valid) return setError('Enter 1 to 1000 stars.');
    if (short) return setError(`${kid.name} has ${balance} stars to take away from.`);
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/stars', { profile_id: kid.id, delta: mode === 'bonus' ? n : -n, reason: 'manual' });
      await refresh('/api/rewards');
      toast(mode === 'bonus' ? `${n} stars added for ${kid.name}` : `${n} stars taken from ${kid.name}`);
      close();
    } catch (err) {
      setError(MESSAGES[codeOf(err)] ?? 'Couldn’t change the stars. Try again.');
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={`Stars for ${kid.name}`}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void save()} disabled={!valid || short} loading={busy}>
            {mode === 'bonus' ? 'Add stars' : 'Take away'}
          </Button>
        </>
      }
    >
      <div class={styles.stack}>
        <Segmented
          label="Bonus or deduct"
          options={[
            { value: 'bonus' as const, label: 'Bonus' },
            { value: 'deduct' as const, label: 'Take away' },
          ]}
          value={mode}
          onChange={setMode}
        />
        <TextField
          type="number"
          label="Stars"
          min={1}
          max={1000}
          value={amount}
          autoFocus
          hint={`${kid.name} has ${balance} stars now.`}
          error={short ? `Only ${balance} to take away.` : valid ? undefined : '1 to 1000 stars'}
          onValue={setAmount}
        />
        {error ? (
          <p class={styles.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

export function RedeemSheet({ reward, kid, balance, close }: { reward: Reward; kid: Member; balance: number; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function redeem() {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/rewards/${reward.id}/redeem`, { profile_id: kid.id });
      await refresh('/api/rewards');
      toast(`${reward.name} redeemed for ${kid.name}`, { kind: 'success' });
      close();
    } catch (err) {
      setError(MESSAGES[codeOf(err)] ?? 'Couldn’t redeem that. Try again.');
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Redeem"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" size="lg" onClick={() => void redeem()} loading={busy}>
            Redeem
          </Button>
        </>
      }
    >
      <div class={styles.stack}>
        <div class={styles.offer}>
          <span class={styles.big} aria-hidden="true">
            {reward.emoji ?? '🎁'}
          </span>
          <div>
            <b>{reward.name}</b>
            <small>
              for {kid.name}, {reward.cost} stars
            </small>
          </div>
        </div>
        <p class={styles.hint}>
          {kid.name} has {balance} stars. After this, {balance - reward.cost} will be left.
          {reward.repeatable ? '' : ' This one can only be redeemed once.'}
        </p>
        {error ? (
          <p class={styles.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
