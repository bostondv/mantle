// Transfers the primary role to another adult who can sign in (PATCH /api/household { primary_member }). The household's
// Google duties (family calendar, meals on it, household chores list, Drive backup) move to that adult's connection.
import { useState } from 'preact/hooks';
import type { MeResponse, Member, PatchHouseholdRequest } from '@fd/shared';
import { Button, Select, Sheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { session } from '../../../layout.ts';
import { failure, HOUSEHOLD, reloadHousehold } from '../common.ts';
import styles from './MemberSheets.module.css';

export function TransferSheet({ adults, current, close }: { adults: Member[]; current: Member; close: () => void }) {
  const [to, setTo] = useState(adults[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const target = adults.find((m) => m.id === to);

  async function transfer() {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await api.patch(HOUSEHOLD, { primary_member: target.id } satisfies PatchHouseholdRequest);
      // the role is the session's too: this phone is no longer the primary
      session.value = await api.getData<MeResponse>('/api/auth/me');
      await reloadHousehold();
      toast(`${target.name} is the primary member now`);
      close();
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title="Transfer the primary role?"
      onClose={close}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="danger" onClick={() => void transfer()} disabled={!target} loading={busy}>
            Transfer
          </Button>
        </>
      }
    >
      <p class={styles.body}>
        {current.name} stops being the primary member. Family calendar, meals on it, the household chores list and the Drive backup
        move to {target?.name ?? 'the new primary'}’s Google account. {current.name} stays an adult with the same access, minus those.
      </p>
      <Select
        label="New primary member"
        value={to}
        onValue={setTo}
        options={adults.map((m) => ({ value: m.id, label: m.name }))}
      />
      {error ? <p class={styles.err} role="alert">{error}</p> : null}
    </Sheet>
  );
}
