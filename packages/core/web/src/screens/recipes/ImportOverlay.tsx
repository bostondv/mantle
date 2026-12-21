// A full-screen, blocking overlay while an import is read: a tossed salad (lazy chunk), playful progress lines that change
// every 2.5 s, and Cancel. When the import fails or runs past 90 s it turns into an error state with Retry and
// "Paste the text instead"; the spinner is never left up. A modal <dialog> (showModal), so it sits in the top layer above
// any open sheet; Esc cancels. Mounted on document.body.
import { render, type ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button, Spinner } from '@fd/ui';
import type { LinkOutcome } from './form/import.ts';
import styles from './ImportOverlay.module.css';

export type ImportSource = 'link' | 'youtube' | 'social' | 'text' | 'pdf' | 'file' | 'photo';

/** What the input looks like, to pick the progress lines. */
export function sourceOfInput(input: string): ImportSource {
  if (/youtu\.?be/i.test(input)) return 'youtube';
  if (/instagram\.com|tiktok\.com|facebook\.com|fb\.watch/i.test(input)) return 'social';
  if (/https?:\/\/|^www\./i.test(input.trim())) return 'link';
  return 'text';
}

const PLAYFUL = [
  'Tossing the salad…',
  'Reading the recipe card upside down…',
  'Asking grandma…',
  'Counting the cumin seeds…',
  'Whisking up the ingredients…',
  'Taste-testing (for science)…',
  'Preheating the oven…',
  'Chopping the onions (no tears)…',
  'Untangling the spaghetti…',
  'Folding in the details…',
];
const SPECIFIC: Partial<Record<ImportSource, string[]>> = {
  youtube: ['Watching the video…', 'Listening for the amounts…'],
  social: ['Peeking at the post…', 'Squinting at the caption…'],
  pdf: ['Flipping through the PDF…'],
  file: ['Flipping through the pages…'],
  photo: ['Deciphering the handwriting…'],
  link: ['Opening the page…'],
};

/** The lines for a source, source-specific ones first, the rest shuffled. */
export function messagesFor(source: ImportSource): string[] {
  const rest = [...PLAYFUL];
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return [...(SPECIFIC[source] ?? []), ...rest];
}

const LINE_MS = 2500;
/** The client gives up on a request after this long. */
export const IMPORT_TIMEOUT_MS = 90_000;

type View = { phase: 'running' } | { phase: 'error'; message: string; reason?: string };

function Overlay({ view, lines, onCancel, onRetry, onPaste }: { view: View; lines: string[]; onCancel: () => void; onRetry: () => void; onPaste: () => void }) {
  const [i, setI] = useState(0);
  const [Salad, setSalad] = useState<ComponentType | null>(null);
  useEffect(() => {
    let live = true;
    void import('./SaladToss.tsx').then((m) => live && setSalad(() => m.default));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (view.phase !== 'running') return;
    const t = setInterval(() => setI((n) => (n + 1) % lines.length), LINE_MS);
    return () => clearInterval(t);
  }, [view.phase, lines]);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => {
      if (d?.open) d.close();
    };
  }, []);

  const error = view.phase === 'error';
  return (
    <dialog
      ref={ref}
      class={styles.overlay}
      role="alertdialog"
      aria-label={error ? 'Import failed' : 'Importing a recipe'}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      {view.phase === 'error' ? (
        <>
          <p class={styles.title}>That didn’t work</p>
          <p class={styles.text} role="alert">
            {view.message}
            {view.reason ? <span class={styles.reason}>Why: {view.reason}</span> : null}
          </p>
          <div class={styles.actions}>
            <Button variant="primary" size="lg" onClick={onRetry}>
              Try again
            </Button>
            <Button size="lg" onClick={onPaste}>
              Paste the text instead
            </Button>
            <Button variant="ghost" size="lg" onClick={onCancel}>
              Close
            </Button>
          </div>
        </>
      ) : (
        <>
          <div class={styles.art} aria-hidden="true">
            {Salad ? <Salad /> : <Spinner size={44} label="Importing" />}
          </div>
          <p class={styles.text} aria-live="polite">
            {lines[i]}
          </p>
          <Button size="lg" onClick={onCancel}>
            Cancel
          </Button>
        </>
      )}
    </dialog>
  );
}

export type OverlayResult = { kind: 'done'; outcome: LinkOutcome } | { kind: 'cancelled' } | { kind: 'paste' };

/**
 * Runs `task` behind the overlay. The task gets a signal that is aborted on Cancel and after IMPORT_TIMEOUT_MS (with a
 * TimeoutError reason). An error outcome shows the error state: Try again runs the task again, "Paste the text instead"
 * resolves { kind: 'paste' }, Close resolves { kind: 'cancelled' }. Any other outcome resolves { kind: 'done' }.
 */
export async function runImportOverlay(source: ImportSource, task: (signal: AbortSignal) => Promise<LinkOutcome>): Promise<OverlayResult> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const lines = messagesFor(source);
  let resolveChoice: ((c: 'cancel' | 'retry' | 'paste') => void) | null = null;
  const choose = (c: 'cancel' | 'retry' | 'paste') => resolveChoice?.(c);
  const show = (view: View) => render(<Overlay view={view} lines={lines} onCancel={() => choose('cancel')} onRetry={() => choose('retry')} onPaste={() => choose('paste')} />, host);
  const wait = () => new Promise<'cancel' | 'retry' | 'paste'>((ok) => (resolveChoice = ok));
  try {
    for (;;) {
      show({ phase: 'running' });
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(new DOMException('timeout', 'TimeoutError')), IMPORT_TIMEOUT_MS);
      const timeout = new Promise<LinkOutcome>((ok) =>
        ctl.signal.addEventListener('abort', () => ok({ kind: 'error', code: 'timeout', message: 'That took too long. Try again, or paste the recipe text instead.' })),
      );
      const cancelled = wait();
      const first = await Promise.race([
        task(ctl.signal).catch((): LinkOutcome => ({ kind: 'error', code: 'network', message: 'Check the connection and try again.' })),
        timeout,
        cancelled,
      ]);
      clearTimeout(timer);
      if (first === 'cancel') {
        ctl.abort();
        return { kind: 'cancelled' };
      }
      if (typeof first === 'string') return { kind: 'cancelled' };
      if (first.kind !== 'error') return { kind: 'done', outcome: first };
      show({ phase: 'error', message: first.message, reason: first.reason });
      const choice = await wait();
      if (choice === 'cancel') return { kind: 'cancelled' };
      if (choice === 'paste') return { kind: 'paste' };
    }
  } finally {
    render(null, host);
    host.remove();
  }
}
