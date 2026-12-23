// Recipe editor for /recipes/new and /recipes/:id/edit, a full sheet over the library / the recipe (App renders the page
// behind it: router `under`). One form for both: saving POSTs or PATCHes the recipe and lands on it. Closing with unsaved
// changes asks first (Sheet `dirty`).
import { useEffect, useState } from 'preact/hooks';
import type { Recipe } from '@fd/shared';
import { Button, Card, EmptyState, Sheet, Skeleton, confirmSheet, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { refreshPrefix } from '../../data.ts';
import { closeOverlay, current, navigate, setNavigationGuard } from '../../router.ts';
import { DetailsFields, HeadsUpField, IngredientsField, StepsField } from './form/FormParts.tsx';
import { emptyForm, type FormState, fromRecipe, snapshot, toRecipeInput } from './form/model.ts';
import { photoSaveMessage } from './form/photo.ts';
import styles from './form/form.module.css';

export default function Edit() {
  const { path, params } = current.value;
  return <Editor key={path} id={params.id} />;
}

function Editor({ id }: { id: string | undefined }) {
  const [form, setForm] = useState<FormState | null>(null);
  /** snapshot of the form as loaded or last saved; differs from the form when there are unsaved edits */
  const [base, setBase] = useState('');
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [titleErr, setTitleErr] = useState(false);
  /** a device photo is uploading: Save waits for it */
  const [photoBusy, setPhotoBusy] = useState(false);
  const dirty = form !== null && snapshot(form) !== base;
  const home = id ? `/recipes/${id}` : '/recipes';

  useEffect(() => {
    let live = true;
    if (!id) {
      const f = emptyForm();
      setForm(f);
      setBase(snapshot(f));
    } else {
      api.getData<Recipe>(`/api/recipes/${id}`).then(
        (r) => {
          if (!live) return;
          const f = fromRecipe(r);
          setForm(f);
          setBase(snapshot(f));
        },
        () => {
          if (live) setFailed(true);
        },
      );
    }
    return () => {
      live = false;
    };
  }, [id]);

  // Unsaved edits: a reload or closing the tab warns. (Closing the sheet asks through Sheet's `dirty`.)
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Browser back / swipe-back / links while dirty: the router asks us; Sheet shows the confirm.
  const [leave, setLeave] = useState<{ proceed: () => void; cancel: () => void } | null>(null);
  const guarded = dirty && !saving;
  useEffect(() => {
    if (!guarded) return;
    setNavigationGuard((proceed) => setLeave({ proceed, cancel: () => setLeave(null) }));
    return () => {
      setNavigationGuard(null);
      setLeave(null);
    };
  }, [guarded]);

  const patch = (p: Partial<FormState>) => setForm((f) => (f ? { ...f, ...p } : f));
  const close = () => closeOverlay(home);

  const save = async () => {
    if (!form || saving || deleting || photoBusy) return;
    if (!form.title.trim()) {
      setTitleErr(true);
      return;
    }
    setSaving(true);
    const input = toRecipeInput(form);
    try {
      const r = id ? await api.patch<Recipe>(`/api/recipes/${id}`, input) : await api.post<Recipe>('/api/recipes', input);
      setBase(snapshot(form));
      void refreshPrefix('/api/recipes');
      // Saved: drop the unsaved-edits guard now. Its effect cleanup runs after this navigation on WebKit, so the
      // close would otherwise be swallowed by the "Leave without saving?" confirm.
      setNavigationGuard(null);
      // Editing: step back to the recipe we came from (or replace the URL on a deep link). New: land on the new recipe.
      if (id) closeOverlay(home);
      else navigate(`/recipes/${r.id}`, { replace: true });
      toast('Recipe saved', { kind: 'success' });
    } catch (e) {
      setSaving(false);
      toast(photoSaveMessage(e) ?? "Couldn't save the recipe. Check the connection and try again.", { kind: 'error' });
    }
  };

  const remove = async () => {
    if (!id || saving || deleting) return;
    const ok = await confirmSheet({ title: `Delete ${form?.title.trim() || 'this recipe'}?`, body: "This can't be undone.", confirmLabel: 'Delete' });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.del(`/api/recipes/${id}`);
      navigate('/recipes', { replace: true });
      toast('Recipe deleted');
    } catch {
      setDeleting(false);
      toast("Couldn't delete the recipe. Try again.", { kind: 'error' });
    }
  };

  const titleError = titleErr && form && !form.title.trim() ? 'Add a title to save' : undefined;

  const title = id ? 'Edit recipe' : 'New recipe';

  if (failed) {
    return (
      <Sheet title={title} size="full" onClose={close} footer={<Button variant="primary" onClick={close}>Close</Button>}>
        <EmptyState icon="utensils" title="Couldn't open this recipe">
          It may have been deleted.
        </EmptyState>
      </Sheet>
    );
  }
  if (!form) {
    return (
      <Sheet title={title} size="full" onClose={close}>
        <div class={styles.form} aria-busy="true">
          <Skeleton height={260} radius={20} />
          <Skeleton height={260} radius={20} />
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      title={title}
      size="full"
      dirty={guarded}
      leave={leave}
      onClose={close}
      footer={
        <>
          {id ? (
            <Button variant="ghost" size="lg" class={styles.footDel} disabled={saving} loading={deleting} onClick={() => void remove()}>
              Delete
            </Button>
          ) : null}
          <Button variant="primary" size="lg" disabled={photoBusy || deleting} loading={saving} onClick={() => void save()}>
            Save recipe
          </Button>
        </>
      }
    >
      <div class={styles.form}>
        <Card as="section" class={styles.col}>
          <DetailsFields form={form} patch={patch} titleError={titleError} notes onPhotoBusy={setPhotoBusy} />
          <HeadsUpField rows={form.headsUp ?? []} onChange={(headsUp) => patch({ headsUp })} />
        </Card>
        <Card as="section" class={styles.col}>
          <h3 class={styles.h3}>
            Ingredients <small>one per line · “# To serve” starts a group</small>
          </h3>
          <IngredientsField rows={form.ings} onChange={(ings) => patch({ ings })} />
          <p class={styles.hint}>Each line is read into amount, unit and item when you save, so servings can scale and groceries can combine.</p>
        </Card>
        <Card as="section" class={styles.col}>
          <h3 class={styles.h3}>Steps</h3>
          <StepsField steps={form.steps} onChange={(steps) => patch({ steps })} />
          <p class={styles.hint}>Times like “20 minutes” become timers in cook mode.</p>
        </Card>
      </div>
    </Sheet>
  );
}
