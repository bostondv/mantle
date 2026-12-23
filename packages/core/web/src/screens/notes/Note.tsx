// One note: title, text, colour and pin. Changes save by themselves (600 ms after the last key, at once for colour and
// pin). A note left empty is archived when you leave it. Delete asks first and archives the note for everyone.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { HouseholdResponse, NoteColor, NoteResponse } from '@fd/shared';
import { Button, IconButton, Sheet, Skeleton, EmptyState, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { useQuery } from '../../data.ts';
import { current, navigate } from '../../router.ts';
import { ago } from '../../shell/format.ts';
import { usePageHeader } from '../../shell/header.ts';
import { noteBg, SWATCHES } from './swatches.ts';
import styles from './Note.module.css';

const DEBOUNCE_MS = 600;

interface Fields {
  title: string;
  body: string;
  color: NoteColor | null;
  pinned: boolean;
}
type Status = 'idle' | 'saving' | 'saved' | 'error';

export default function Note() {
  const id = current.value.params.id ?? '';
  const path = `/api/notes/${encodeURIComponent(id)}`;
  usePageHeader({ title: 'Note', back: '/notes' });
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const members = household.data.value?.members;

  const [loaded, setLoaded] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [fields, setFields] = useState<Fields>({ title: '', body: '', color: null, pinned: false });
  const [status, setStatus] = useState<Status>('idle');
  const [meta, setMeta] = useState<{ by: string | null; at: number } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // the latest values, read by the save loop (state would be stale inside timers and unmount)
  const draft = useRef<Fields>(fields);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inflight = useRef(false);
  const queued = useRef(false);
  const gone = useRef(false);
  const bodyEl = useRef<HTMLTextAreaElement>(null);

  const same = (a: Fields, b: Fields) => a.title === b.title && a.body === b.body && a.color === b.color && a.pinned === b.pinned;

  /** Sends the latest fields. A second call while one is in flight waits for it, then sends again. */
  const flush = async (): Promise<void> => {
    if (gone.current) return;
    if (inflight.current) {
      queued.current = true;
      return;
    }
    inflight.current = true;
    try {
      do {
        queued.current = false;
        const snap = { ...draft.current };
        setStatus('saving');
        const { note } = await api.patch<NoteResponse>(path, snap);
        setMeta({ by: note.updated_by, at: note.updated_at });
        dirty.current = !same(snap, draft.current);
        if (!queued.current && !dirty.current) setStatus('saved');
      } while (queued.current);
    } catch {
      setStatus('error');
    } finally {
      inflight.current = false;
    }
  };

  const scheduleSave = () => {
    dirty.current = true;
    setStatus('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  };

  const change = (next: Partial<Fields>, now: boolean) => {
    draft.current = { ...draft.current, ...next };
    setFields(draft.current);
    if (now) {
      clearTimeout(timer.current);
      dirty.current = true;
      void flush();
    } else scheduleSave();
  };

  // load
  useEffect(() => {
    let alive = true;
    gone.current = false;
    dirty.current = false;
    setLoaded('loading');
    api
      .getData<NoteResponse>(path)
      .then(({ note }) => {
        if (!alive) return;
        const f = { title: note.title, body: note.body, color: note.color, pinned: note.pinned };
        draft.current = f;
        setFields(f);
        setMeta({ by: note.updated_by, at: note.updated_at });
        setLoaded('ready');
      })
      .catch((err: unknown) => {
        if (alive) setLoaded(err instanceof ApiError && err.status === 404 ? 'missing' : 'error');
      });
    return () => {
      alive = false;
    };
  }, [path]);

  // leave: a note with nothing in it is archived; otherwise unsaved text is sent now
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden' && dirty.current) {
        clearTimeout(timer.current);
        void flush();
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      clearTimeout(timer.current);
      if (gone.current) return;
      const d = draft.current;
      if (d.title.trim() === '' && d.body.trim() === '') {
        gone.current = true;
        void api.del(path).catch(() => undefined);
      } else if (dirty.current) void flush();
    };
  }, [path]);

  // the text box grows with its text
  useLayoutEffect(() => {
    const el = bodyEl.current;
    if (!el) return;
    // Collapsing to `auto` shortens the document for a moment. With the keyboard up the browser then clamps the scroll
    // position (and iOS scrolls again to find the caret), so the page jumps past the end and corrects itself. Keep the
    // scroll position through the resize and only touch the height when it changes.
    const y = window.scrollY;
    el.style.height = 'auto';
    const h = `${el.scrollHeight}px`;
    el.style.height = h;
    if (window.scrollY !== y) window.scrollTo(window.scrollX, y);
  }, [fields.body, loaded]);

  const remove = async () => {
    setConfirming(false);
    setDeleting(true);
    gone.current = true;
    clearTimeout(timer.current);
    try {
      await api.del(path);
    } catch {
      gone.current = false;
      setDeleting(false);
      toast("Couldn’t delete that. Try again.", { kind: 'error' });
      return;
    }
    navigate('/notes');
    toast('Note deleted');
  };

  if (loaded === 'loading')
    return (
      <div class={styles.wrap} aria-busy="true">
        <Skeleton height={44} />
        <Skeleton height={200} radius={18} />
      </div>
    );
  if (loaded === 'missing')
    return (
      <EmptyState icon="sticky-note" title="That note is gone" action={<Button variant="primary" href="/notes">Back to Notes</Button>}>
        It may have been deleted.
      </EmptyState>
    );
  if (loaded === 'error')
    return (
      <EmptyState icon="wifi" title="Couldn’t open this note" action={<Button variant="primary" onClick={() => location.reload()}>Reload</Button>}>
        Check your connection and try again.
      </EmptyState>
    );

  const byName = members?.find((m) => m.id === meta?.by)?.name;
  const stamp = meta ? (byName ? `${byName} · ${ago(meta.at)}` : ago(meta.at)) : '';
  const statusText = status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : status === 'error' ? 'Not saved' : '';

  return (
    <div class={styles.wrap} style={{ background: noteBg(fields.color) }}>
      <div class={styles.bar}>
        <div role="group" aria-label="Colour" class={styles.swatches}>
          {SWATCHES.map((s) => (
            <button
              key={s.label}
              type="button"
              class={`${styles.swatch}${s.color === fields.color ? ` ${styles.swOn}` : ''}`}
              style={{ background: s.bg }}
              aria-label={s.label}
              aria-pressed={s.color === fields.color}
              onClick={() => change({ color: s.color }, true)}
            />
          ))}
        </div>
        <span class={styles.grow} />
        <span class={styles.status} role="status" aria-live="polite">
          {statusText}
          {status === 'error' ? (
            <button type="button" class={styles.retry} onClick={() => void flush()}>
              Try again
            </button>
          ) : null}
        </span>
        <IconButton
          icon={fields.pinned ? 'pin-off' : 'pin'}
          aria-label={fields.pinned ? 'Unpin' : 'Pin to top'}
          aria-pressed={fields.pinned}
          size="sm"
          onClick={() => change({ pinned: !fields.pinned }, true)}
        />
        <IconButton icon="trash-2" aria-label="Delete note" size="sm" loading={deleting} onClick={() => setConfirming(true)} />
      </div>

      <input
        class={styles.titleIn}
        type="text"
        placeholder="Title"
        aria-label="Note title"
        maxLength={200}
        value={fields.title}
        onInput={(e) => change({ title: (e.currentTarget as HTMLInputElement).value }, false)}
      />
      <textarea
        ref={bodyEl}
        class={styles.bodyIn}
        aria-label="Note text"
        placeholder={'Write here. Start a line with [ ] for a checkbox or - for a bullet.'}
        rows={6}
        value={fields.body}
        onInput={(e) => change({ body: (e.currentTarget as HTMLTextAreaElement).value }, false)}
      />
      <small class={styles.meta}>{stamp}</small>

      {confirming ? (
        <Sheet
          title="Delete this note?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button size="lg" variant="danger" onClick={() => void remove()}>
                Delete note
              </Button>
            </>
          }
        >
          <p class={styles.confirm}>It is removed for everyone in the family.</p>
        </Sheet>
      ) : null}
    </div>
  );
}
