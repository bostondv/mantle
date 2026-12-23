// "Send recipes from your iPhone" (Settings > You): the import token for the Shortcut that posts a link, text, PDF or
// file to the dashboard, with the setup steps. The token is shown once, right after it is made; the Worker keeps only its hash.
import { useEffect, useState } from 'preact/hooks';
import type { ImportTokenCreated, ImportTokenStatus } from '@fd/shared';
import { Button, Card, Skeleton, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { ago } from '../../shell/format.ts';
import styles from './ImportShortcut.module.css';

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

const fmt = (ts: number) => ago(ts);

export function ImportShortcut() {
  const [status, setStatus] = useState<ImportTokenStatus | null>(null);
  const [fresh, setFresh] = useState<ImportTokenCreated | null>(null);
  const [busy, setBusy] = useState<'make' | 'revoke' | null>(null);

  useEffect(() => {
    let live = true;
    api.getData<ImportTokenStatus>('/api/me/import-token').then(
      (s) => live && setStatus(s),
      () => live && setStatus({ exists: false, created_at: null, last_used_at: null }),
    );
    return () => {
      live = false;
    };
  }, []);

  async function make() {
    setBusy('make');
    try {
      const t = await api.post<ImportTokenCreated>('/api/me/import-token');
      setFresh(t);
      setStatus(t);
    } catch {
      toast('Couldn’t make a token', { kind: 'error' });
    } finally {
      setBusy(null);
    }
  }
  async function revoke() {
    setBusy('revoke');
    try {
      await api.del('/api/me/import-token');
      setFresh(null);
      setStatus({ exists: false, created_at: null, last_used_at: null });
      toast('Import token revoked');
    } catch {
      toast('Couldn’t revoke the token', { kind: 'error' });
    } finally {
      setBusy(null);
    }
  }
  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast('Couldn’t copy. Select the text and copy it.', { kind: 'error' });
    }
  }

  const inbox = fresh?.inbox_url ?? `${location.origin}/api/recipes/import/inbox`;
  return (
    <Card as="section" class={styles.card}>
      <h3 class={styles.title}>Send recipes from your iPhone</h3>
      <p>
        iPhones can’t share straight to a home-screen app. A Shortcut can: it sends a link, text, PDF or file from the Share Sheet to your
        recipe import. The token below is how it proves it’s you.
      </p>
      {status === null ? (
        <Skeleton height={44} radius={12} />
      ) : (
        <>
          {fresh ? (
            <div class={styles.once}>
              <b>Your import token. Copy it now; it won’t be shown again.</b>
              <code class={styles.token}>{fresh.token}</code>
              <div class={styles.row}>
                <Button size="sm" onClick={() => void copy(fresh.token, 'Token')}>
                  Copy token
                </Button>
              </div>
            </div>
          ) : status.exists ? (
            <p class={styles.meta}>
              Token made {fmt(status.created_at ?? 0)}
              {status.last_used_at ? `, last used ${fmt(status.last_used_at)}` : ', not used yet'}.
            </p>
          ) : null}
          <div class={styles.row}>
            <Button size="sm" variant={status.exists ? 'secondary' : 'primary'} disabled={busy !== null} loading={busy === 'make'} onClick={() => void make()}>
              {status.exists ? 'Make a new token' : 'Make an import token'}
            </Button>
            {status.exists ? (
              <Button size="sm" disabled={busy !== null} loading={busy === 'revoke'} onClick={() => void revoke()}>
                Revoke
              </Button>
            ) : null}
          </div>
          {status.exists ? <small class={styles.meta}>A new token stops the old one working. Revoke it if a phone is lost.</small> : null}
        </>
      )}
      <details class={styles.steps}>
        <summary>Shortcut setup steps</summary>
        <pre class={styles.pre}>{shortcutSteps(inbox)}</pre>
        <Button size="sm" onClick={() => void copy(shortcutSteps(inbox), 'Steps')}>
          Copy steps
        </Button>
      </details>
    </Card>
  );
}
