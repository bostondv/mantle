// "Add to meal plan" on the recipe page: pick one of the next 14 days and a meal (dinner by default).
import { useState } from 'preact/hooks';
import type { MealType } from '@fd/shared';
import { Button, Segmented, Sheet, toast } from '@fd/ui';
import { today } from '../../clock.ts';
import { navigate } from '../../router.ts';
import { useWhoIsAdding, WhoIsAddingRow } from '../../shell/WhoIsAdding.tsx';
import { addDish } from '../meals/plan.ts';
import { addDays, dayLabel, dayNum, mealHref, MEAL_LABEL, weekdayShort } from '../meals/weeks.ts';
import styles from './AddToPlanSheet.module.css';

const MEAL_OPTIONS: { value: MealType; label: string }[] = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
];

export function AddToPlanSheet({ recipeId, title, onClose }: { recipeId: string; title: string; onClose: () => void }) {
  const now = today();
  const days = Array.from({ length: 14 }, (_, i) => addDays(now, i));
  const [date, setDate] = useState(now);
  const [meal, setMeal] = useState<MealType>('dinner');
  const [who, setWho] = useWhoIsAdding();
  const [busy, setBusy] = useState(false);
  const label = `${dayLabel(date)} ${MEAL_LABEL[meal].toLowerCase()}`;

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await addDish(date, meal, { recipe_id: recipeId }, { added_by: who });
      onClose();
      toast(`${title} added to ${label}`, { kind: 'success', action: { label: 'View', onClick: () => navigate(mealHref(date, meal, saved.position)) } });
    } catch {
      setBusy(false);
      toast("Couldn't add that to the plan. Try again.", { kind: 'error' });
    }
  };

  return (
    <Sheet
      title="Add to meal plan"
      subtitle={title}
      onClose={onClose}
      footer={
        <Button variant="primary" size="lg" disabled={busy} onClick={() => void save()}>
          Add to {label}
        </Button>
      }
    >
      <div class={styles.days} role="group" aria-label="Day">
        {days.map((d) => (
          <button key={d} type="button" class={d === date ? styles.on : ''} aria-pressed={d === date} onClick={() => setDate(d)}>
            {d === now ? 'Today' : weekdayShort(d)}
            <b>{dayNum(d)}</b>
          </button>
        ))}
      </div>
      <Segmented class={styles.seg} label="Meal" options={MEAL_OPTIONS} value={meal} onChange={setMeal} />
      <WhoIsAddingRow value={who} onChange={setWho} />
    </Sheet>
  );
}
