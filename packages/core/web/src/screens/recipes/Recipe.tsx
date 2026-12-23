// Recipe page (design/mocks/recipe.html): the shared RecipeBody (art, title, tags, times, servings, ingredients, steps)
// plus this page's header actions. Arriving from Meals (?from=/meals…) the back button returns there.
import { useState } from 'preact/hooks';
import { api } from '../../api.ts';
import { Button, IconButton, confirmSheet, toast } from '@fd/ui';
import { current, navigate } from '../../router.ts';
import { usePageHeader } from '../../shell/header.ts';
import { AddToPlanSheet } from './AddToPlanSheet.tsx';
import { FavouriteButton, RecipeBody, useRecipeView } from './RecipeBody.tsx';

/** `?from=` is an in-app path (never another site). */
const safeFrom = (s: string | null) => (s && s.startsWith('/') && !s.startsWith('//') ? s : null);

export default function Recipe() {
  // Keyed by id: moving from one recipe to another starts with fresh servings and ticks.
  const id = current.value.params.id ?? '';
  return <RecipePage key={id} id={id} />;
}

function RecipePage({ id }: { id: string }) {
  const v = useRecipeView(id);
  const { r, base } = v;
  const from = safeFrom(current.value.query.get('from'));
  const [planning, setPlanning] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const remove = async () => {
    if (!r) return;
    const ok = await confirmSheet({ title: `Delete ${r.title}?`, body: "This can't be undone.", confirmLabel: 'Delete' });
    if (!ok) return;
    setDeleting(true);
    try {
      await api.del(base);
      toast(`Deleted ${r.title}`, { kind: 'success' });
      navigate('/recipes');
    } catch {
      setDeleting(false);
      toast("Couldn't delete that recipe. Try again.", { kind: 'error' });
    }
  };
  const plan = () => setPlanning(true);

  usePageHeader({
    title: r?.title ?? 'Recipe',
    back: from ?? '/recipes',
    phoneActions: r ? [{ icon: 'calendar-plus', label: 'Add to meal plan', haspopup: 'dialog', onClick: plan }] : undefined,
    actions: r ? (
      <>
        <FavouriteButton v={v} />
        <Button icon="calendar-plus" onClick={plan}>
          Add to plan
        </Button>
        <Button href={`/recipes/${encodeURIComponent(id)}/edit`} icon="pencil">
          Edit
        </Button>
        <IconButton icon="trash-2" aria-label="Delete recipe" loading={deleting} onClick={() => void remove()} />
      </>
    ) : undefined,
  });

  return (
    <>
      <RecipeBody
        v={v}
        phoneRow={
          <>
            <Button href={`/recipes/${encodeURIComponent(id)}/edit`} icon="pencil">
              Edit
            </Button>
            <FavouriteButton v={v} />
            <IconButton icon="trash-2" aria-label="Delete recipe" loading={deleting} onClick={() => void remove()} />
          </>
        }
      />
      {planning && r ? <AddToPlanSheet recipeId={id} title={r.title} onClose={() => setPlanning(false)} /> : null}
    </>
  );
}
