// Connected apps > Recipes from your iPhone: the import token for the Shortcut that posts a link, text, PDF or file to the dashboard, with
// the setup steps. The token is shown once, right after it is made; the Worker keeps only its hash.
import { useState } from 'preact/hooks';
import type { ImportTokenCreated, ImportTokenStatus } from '@fd/shared';
import { Button, confirmSheet, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { setData, useQuery } from '../../../data.ts';
import { ago } from '../../../shell/format.ts';
import code from '../code.module.css';
import { copyText, IMPORT_TOKEN } from '../common.ts';
import { ActionRow, FailedRow, Group, LoadingRows, Row } from '../rows.tsx';

/** The setup steps, as plain text for the Copy button. */
export function shortcutSteps(inboxUrl: string): string {
  return [
    'Shortcuts app > + New Shortcut. Name it "Add recipe". Open its (i) settings and turn on Show in Share Sheet.',
    'Share Sheet Types: URLs, Text, PDFs, Files (leave Images off).',
    '1. "Receive input from Share Sheet" (set to Quick Look/Stop if there is no input).',
    `2. "Get Contents of URL": ${inboxUrl}`,
    '   Show More > Method: POST > Request Body: Form.',
    '   Headers: add "Authorization" = "Bearer " followed by your import token.',
    '   Form fields: if the input is a file or PDF, add a File field named "file" = Shortcut Input.',
    '   Otherwise add a Text field named "text" = Shortcut Input (a link in "text" works too).',
    '3. "Get Dictionary Value" for the key "open" from Contents of URL.',
    '4. "Open URLs" with that value. The dashboard opens and reads the recipe.',
  ].join('\n');
}

export default function Iphone() {
  const q = useQuery<ImportTokenStatus>(IMPORT_TOKEN, { poll: false });
  const [fresh, setFresh] = useState<ImportTokenCreated | null>(null);
  const [busy, setBusy] = useState<'make' | 'revoke' | null>(null);
  const status = q.data.value;

  async function make() {
    if (status?.exists && !(await confirmSheet({ title: 'Make a new token?', body: 'The token your Shortcut uses now stops working.', confirmLabel: 'Make a new token' }))) return;
    setBusy('make');
    try {
      const t = await api.post<ImportTokenCreated>(IMPORT_TOKEN);
      setFresh(t);
      setData<ImportTokenStatus>(IMPORT_TOKEN, { exists: true, created_at: t.created_at, last_used_at: t.last_used_at });
    } catch {
      toast('Couldn’t make a token', { kind: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function revoke() {
    if (!(await confirmSheet({ title: 'Revoke the import token?', body: 'The Shortcut stops working at once. You can make a new token at any time.', confirmLabel: 'Revoke' }))) return;
    setBusy('revoke');
    try {
      await api.del(IMPORT_TOKEN);
      setFresh(null);
      setData<ImportTokenStatus>(IMPORT_TOKEN, { exists: false, created_at: null, last_used_at: null });
      toast('Import token revoked');
    } catch {
      toast('Couldn’t revoke the token', { kind: 'error' });
    } finally {
      setBusy(null);
    }
  }

  const steps = shortcutSteps(fresh?.inbox_url ?? `${location.origin}/api/recipes/import/inbox`);
  return (
    <>
      <Group title="Import token" note="An iPhone can’t share straight to a home-screen app, but a Shortcut can: it sends a link, text, PDF or file to your recipes. The token is how it proves it’s you.">
        {status ? (
          <>
            {status.exists ? <Row title={`Made ${ago(status.created_at ?? 0)}`} sub={status.last_used_at ? `Last used ${ago(status.last_used_at)}` : 'Not used yet'} /> : null}
            <ActionRow icon="plus" label={status.exists ? 'Make a new token' : 'Make an import token'} disabled={busy !== null} loading={busy === 'make'} onClick={() => void make()} />
            {status.exists ? <ActionRow icon="x" label="Revoke" danger disabled={busy !== null} loading={busy === 'revoke'} onClick={() => void revoke()} /> : null}
          </>
        ) : q.error.value ? (
          <FailedRow what="your token" retry={() => void q.refresh()} />
        ) : (
          <LoadingRows n={1} />
        )}
      </Group>
      {fresh ? (
        <div class={code.once}>
          <b>Your import token. Copy it now; it won’t be shown again.</b>
          <code class={code.token}>{fresh.token}</code>
          <Button size="sm" onClick={() => void copyText(fresh.token, 'Token')}>
            Copy token
          </Button>
        </div>
      ) : null}
      <Group title="Shortcut setup steps">
        <pre class={code.pre}>{steps}</pre>
        <ActionRow icon="copy" label="Copy steps" onClick={() => void copyText(steps, 'Steps')} />
      </Group>
    </>
  );
}
