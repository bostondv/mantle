// The right column of the wide Meals screen: the recipe page's own view in one column for a planned recipe, or a small
// editable card for a note, leftovers or eat-out dish.
import { useState } from 'preact/hooks';
import type { MealEntry } from '@fd/shared';
import { Button, Card, EmptyState, TextArea, toast } from '@fd/ui';
import { FavouriteButton, RecipeBody, useRecipeView } from '../recipes/RecipeBody.tsx';
import view from '../recipes/view/view.module.css';
import { MealNote } from './MealNote.tsx';
import { removeDish, saveText } from './plan.ts';
import { mealArt } from './weeks.ts';

/** Takes the dish off the plan (the toast offers Undo); a screen that shows only this dish then leaves it. */
function remove(entry: MealEntry, onRemoved?: () => void) {
  void removeDish(entry);
  onRemoved?.();
}

export function MealDetail({ entry, onAdd, onRemoved }: { entry: MealEntry | undefined; onAdd: (el: HTMLElement) => void; onRemoved?: () => void }) {
  if (!entry) {
    return (
      <EmptyState icon="utensils" title="Nothing planned here" action={<Button variant="primary" icon="plus" onClick={(e) => onAdd(e.currentTarget as HTMLElement)}>Add…</Button>}>
        Plan a recipe, a note, leftovers or eating out for this meal.
      </EmptyState>
    );
  }
  return entry.recipe_id ? <RecipeDetail key={entry.id} entry={entry} recipeId={entry.recipe_id} onRemoved={onRemoved} /> : <NoteDetail key={entry.id} entry={entry} onRemoved={onRemoved} />;
}

function RecipeDetail({ entry, recipeId, onRemoved }: { entry: MealEntry; recipeId: string; onRemoved?: () => void }) {
  const v = useRecipeView(recipeId);
  return (
    <RecipeBody
      v={v}
      column
      note={<MealNote entry={entry} />}
      heroActions={
        <>
          <FavouriteButton v={v} />
          <Button size="lg" icon="trash-2" onClick={() => remove(entry, onRemoved)}>
            Remove
          </Button>
        </>
      }
    />
  );
}

function NoteDetail({ entry, onRemoved }: { entry: MealEntry; onRemoved?: () => void }) {
  const [text, setText] = useState(entry.free_text ?? entry.title);
  const [failed, setFailed] = useState(false);
  const art = mealArt(entry);
  const dirty = text.trim() !== (entry.free_text ?? entry.title) && text.trim().length > 0;
  const save = () => {
    setFailed(false);
    saveText(entry, text.trim()).catch(() => {
      setFailed(true);
      toast("Couldn't save that. Your text is still here.", { kind: 'error' });
    });
  };
  return (
    <div class={`${view.rec} ${view.one}`}>
      <Card pad={false} class={view.hero}>
        <div class={view.art} style={{ background: art.background }}>
          {art.emoji}
        </div>
        <div class={view.bd}>
          <TextArea aria-label="Meal note" rows={3} maxLength={200} value={text} onValue={setText} />
          {failed ? <p class={view.added}>Not saved. Try Save again.</p> : null}
          <div class={view.actRow}>
            <Button variant="primary" size="lg" disabled={!dirty} onClick={save}>
              Save
            </Button>
            <Button size="lg" icon="trash-2" onClick={() => remove(entry, onRemoved)}>
              Remove
            </Button>
          </div>
          <MealNote entry={entry} />
        </div>
      </Card>
    </div>
  );
}
