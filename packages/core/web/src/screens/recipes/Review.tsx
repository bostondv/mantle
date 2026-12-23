// Review of an import (/drafts/:id), a full sheet over the library (router `under`). Edits save to the draft as you go (debounced PATCH), so either
// device can finish it. Save turns the draft into a recipe; Discard deletes the draft. Lines the reader guessed or
// couldn't read are highlighted, with counts at the top.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Draft, DraftSourceType, Recipe } from '@fd/shared';
import { Button, Card, EmptyState, Icon, Sheet, Skeleton, confirmSheet, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { refreshPrefix } from '../../data.ts';
import { closeOverlay, current, navigate } from '../../router.ts';
import { AddedBy } from './view/AddedBy.tsx';
import { DetailsFields, IngredientsField, StepsField } from './form/FormParts.tsx';
import { countsOf, fromDraft, type FormState, mergeParsed, toDraftData } from './form/model.ts';
import { photoSaveMessage } from './form/photo.ts';
import styles from './form/form.module.css';

/** Quiet period after the last edit before the draft is saved (ms). */
const DEBOUNCE_MS = 700;

type SaveState = 'idle' | 'blank' | 'saving' | 'saved' | 'error';

const SOURCE: Record<DraftSourceType, { icon: string; bg: string; fg: string; warn: string | null }> = {
  url: { icon: 'link', bg: '#E4EEFB', fg: '#1B408F', warn: 'Read from the recipe page. Check the highlighted lines. Nothing is saved until you tap Save recipe.' },
  caption: { icon: 'type', bg: '#EDE9FC', fg: '#432D9B', warn: 'Read by AI from the caption. Check the highlighted lines. Nothing is saved until you tap Save recipe.' },
  photo: { icon: 'camera', bg: '#E1F3EA', fg: '#115D3E', warn: 'Read by AI from the photo. Check the highlighted lines. Nothing is saved until you tap Save recipe.' },
  manual: { icon: 'pencil', bg: '#FBF0D9', fg: '#7F4C05', warn: null },
};

const STATUS: Record<SaveState, string> = {
  idle: 'Changes save as you go',
  blank: 'Add a title to save your changes',
  saving: 'Saving…',
  saved: 'All changes saved',
  error: 'Not saved yet. Check the connection.',
};

function sourceText(d: Draft): string {
  switch (d.source_type) {
    case 'url':
      return d.draft?.source_site ? `From ${d.draft.source_site}` : 'From a recipe page';
    case 'caption':
      return 'From a pasted caption';
    case 'photo':
      return 'From a photo';
    default:
      return 'Typed in';
  }
}

export default function Review() {
  const { path, params } = current.value;
  return <Reviewer key={path} id={params.id ?? ''} />;
}

function Reviewer({ id }: { id: string }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [failed, setFailed] = useState(false);
  const [state, setState] = useState<SaveState>('idle');
  const [saving, setSaving] = useState(false);
  const [titleErr, setTitleErr] = useState(false);
  /** a device photo is uploading: Save waits for it */
  const [photoBusy, setPhotoBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  /** the form as the person last left it; the server's reading is merged onto it */
  const latest = useRef<FormState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** saves run one after another, so an older response can't land after a newer one */
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** the last save failed, so the draft on the server may not match what is on screen */
  const lastFailed = useRef(false);
  /** the photo the server last kept for this draft, so a refused one can be put back */
  const accepted = useRef<{ photoKey: string | null; photoUrl: string | null }>({ photoKey: null, photoUrl: null });

  const commit = (f: FormState) => {
    latest.current = f;
    setForm(f);
  };

  // Sends the draft as it is now, then applies the server's reading of each line that hasn't changed since.
  const send = async () => {
    const f = latest.current;
    if (!f) return;
    if (!f.title.trim()) {
      setState('blank');
      return;
    }
    const { data, keys } = toDraftData(f);
    const sentRaw = keys.map((k) => f.ings.find((r) => r.key === k)?.raw.trim() ?? '');
    setState('saving');
    try {
      const saved = await api.patch<Draft>(`/api/drafts/${id}`, { draft: data });
      accepted.current = { photoKey: f.photoKey, photoUrl: saved.photo_url };
      const cur = latest.current ?? f;
      const reading = saved.draft;
      commit({
        ...cur,
        ings: mergeParsed(cur.ings, keys, sentRaw, reading?.ingredients ?? []),
        emoji: cur.emojiPicked ? cur.emoji : (reading?.emoji ?? cur.emoji),
      });
      lastFailed.current = false;
      setState('saved');
    } catch (e) {
      lastFailed.current = true;
      setState('error');
      const photo = photoSaveMessage(e);
      if (!photo) return;
      toast(photo, { kind: 'error' });
      // the server refused this photo and still has the one it kept: put that back and resend, so the rest of the draft saves
      const cur = latest.current;
      if (cur && cur.photoKey === f.photoKey && f.photoKey !== accepted.current.photoKey) {
        commit({ ...cur, photoKey: accepted.current.photoKey, photoUrl: accepted.current.photoUrl });
        queue.current = queue.current.then(send);
      }
    }
  };

  const flush = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    queue.current = queue.current.then(send);
    return queue.current;
  };

  const edit = (p: Partial<FormState>) => {
    if (!latest.current) return;
    commit({ ...latest.current, ...p });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  };

  useEffect(() => {
    let live = true;
    api.getData<Draft>(`/api/drafts/${id}`).then(
      (d) => {
        if (!live) return;
        if (d.recipe_id) {
          navigate(`/recipes/${d.recipe_id}`, { replace: true });
          return;
        }
        setDraft(d);
        const f = fromDraft(d);
        commit(f);
        accepted.current = { photoKey: f.photoKey, photoUrl: f.photoUrl };
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [id]);

  // Leaving the screen with an edit still waiting for its debounce: send it now.
  useEffect(
    () => () => {
      if (timer.current !== undefined) void flush();
    },
    [],
  );

  const save = async () => {
    if (!latest.current || saving || photoBusy || discarding) return;
    if (!latest.current.title.trim()) {
      setTitleErr(true);
      return;
    }
    setSaving(true);
    await flush();
    // a refused photo is put back and resent after the flush that failed: wait for that resend too
    await queue.current;
    if (lastFailed.current) {
      setSaving(false);
      toast("Your last changes didn't save. Check the connection and try again.", { kind: 'error' });
      return;
    }
    try {
      const recipe = await api.post<Recipe>(`/api/drafts/${id}/save`);
      void refreshPrefix('/api/recipes');
      void refreshPrefix('/api/drafts');
      navigate(`/recipes/${recipe.id}`, { replace: true });
      toast('Recipe saved', { kind: 'success' });
    } catch (e) {
      setSaving(false);
      toast(e instanceof ApiError && e.code === 'already_saved' ? 'This draft is already saved.' : "Couldn't save the recipe. Try again.", { kind: 'error' });
    }
  };

  const discard = async () => {
    const ok = await confirmSheet({ title: 'Discard this draft?', body: "This can't be undone.", confirmLabel: 'Discard' });
    if (!ok) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    setDiscarding(true);
    try {
      await api.del(`/api/drafts/${id}`);
      void refreshPrefix('/api/drafts');
      navigate('/recipes', { replace: true });
      toast('Draft discarded');
    } catch {
      setDiscarding(false);
      toast("Couldn't discard the draft. Try again.", { kind: 'error' });
    }
  };

  const titleError = titleErr && form && !form.title.trim() ? 'Add a title to save' : undefined;
  const counts = form ? countsOf(form.ings) : null;
  const meta = draft ? SOURCE[draft.source_type] : null;
  const sourceLine = draft ? sourceText(draft) : '';

  const close = () => closeOverlay('/recipes');

  if (failed) {
    return (
      <Sheet title="Check the draft" size="full" onClose={close} footer={<Button variant="primary" onClick={close}>Close</Button>}>
        <EmptyState icon="file-text" title="This draft is gone">
          It may have been discarded or saved already.
        </EmptyState>
      </Sheet>
    );
  }
  if (!form || !draft || !counts || !meta) {
    return (
      <Sheet title="Check the draft" size="full" onClose={close}>
        <div class={styles.form} aria-busy="true">
          <Skeleton height={260} radius={20} />
          <Skeleton height={260} radius={20} />
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      title="Check the draft"
      subtitle={photoBusy ? 'Uploading photo…' : STATUS[state]}
      size="full"
      onClose={close}
      footer={
        <>
          <Button variant="ghost" size="lg" class={styles.footDel} loading={discarding} onClick={() => void discard()}>
            Discard
          </Button>
          <Button variant="primary" size="lg" icon="check" disabled={photoBusy || discarding} loading={saving} onClick={() => void save()}>
            Save recipe
          </Button>
        </>
      }
    >
      <div class={styles.form}>
        <Card as="section" class={styles.col}>
          <div class={styles.src}>
            <span class={styles.srcIc} style={{ background: meta.bg, color: meta.fg }}>
              <Icon name={meta.icon} />
            </span>
            <div class={styles.srcTx}>
              <b>{form.title || 'Untitled'}</b>
              <small>{sourceLine}</small>
            </div>
          </div>
          {draft ? <AddedBy by={draft.created_by} at={draft.created_at} verb="Started" /> : null}
          {meta.warn ? (
            <div class={styles.warn}>
              <Icon name="sparkles" />
              <span>{meta.warn}</span>
            </div>
          ) : null}
          <div class={styles.counts} aria-label="Ingredient check">
            <span>
              Read<b>{counts.read}</b>
            </span>
            <span class={styles.cAmber}>
              Guessed<b>{counts.guessed}</b>
            </span>
            <span class={styles.cRed}>
              No amount<b>{counts.missing}</b>
            </span>
            {counts.unparsed ? (
              <span class={styles.cAmber}>
                Check<b>{counts.unparsed}</b>
              </span>
            ) : null}
          </div>
          <DetailsFields form={form} patch={edit} titleError={titleError} onPhotoBusy={setPhotoBusy} />
        </Card>
        <Card as="section" class={styles.col}>
          <h3 class={styles.h3}>
            Ingredients <small>tap a line to fix it</small>
          </h3>
          <IngredientsField rows={form.ings} onChange={(ings) => edit({ ings })} />
          <p class={styles.hint}>Each line is read into amount, unit and item. Lines with no amount or a guessed one are highlighted.</p>
        </Card>
        <Card as="section" class={styles.col}>
          <h3 class={styles.h3}>Steps</h3>
          <StepsField steps={form.steps} onChange={(steps) => edit({ steps })} />
        </Card>
      </div>
    </Sheet>
  );
}
