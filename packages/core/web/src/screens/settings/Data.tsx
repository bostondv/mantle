// Data (adults): export everything as one JSON file. Every member's email and every calendar link is in it, so the copy is private.
// Deleting the household is not offered here: the Worker has no route for it yet (it is a Durable Object call the front reaches).
import { useState } from 'preact/hooks';
import { Button, Card, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { failure } from './common.ts';
import styles from './Settings.module.css';

export function Data() {
  const [busy, setBusy] = useState(false);

  async function exportAll() {
    setBusy(true);
    try {
      const { blob, filename } = await api.file('/api/household/export');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename ?? 'mantle-export.json';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Export downloaded');
    } catch (err) {
      toast(failure(err), { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class={styles.section} id="data" aria-labelledby="data-title">
      <h2 class={styles.sectionTitle} id="data-title">
        Data
      </h2>
      <Card as="section" class={styles.card}>
        <h3 class={styles.groupTitle}>Export everything</h3>
        <p>One file with everything the household keeps, except sign-in sessions. It holds everyone’s email address and your calendar links, so keep it private.</p>
        <div class={styles.actions}>
          <span />
          <Button variant="secondary" icon="download" disabled={busy} onClick={() => void exportAll()}>
            {busy ? 'Preparing…' : 'Export everything'}
          </Button>
        </div>
      </Card>
    </section>
  );
}
