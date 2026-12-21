// Wide Meals (tablet, desktop, frame): the schedule list on the left, the selected meal's recipe on the right.
// The selection is in the URL (/meals?day=2026-10-12&meal=dinner[&pos=1]) so Back works; with none, tonight's dinner.
import { useState } from 'preact/hooks';
import type { MealEntry, MealsResponse, MealType } from '@fd/shared';
import { Button, Skeleton } from '@fd/ui';
import { today } from '../../clock.ts';
import { useQuery } from '../../data.ts';
import { current } from '../../router.ts';
import { usePageHeader } from '../../shell/header.ts';
import { AddMealPopover } from './AddMeal.tsx';
import { MealDetail } from './MealDetail.tsx';
import styles from './Meals.module.css';
import { jumpToToday, Schedule } from './Schedule.tsx';
import { dayLabel, isDay, MEAL_LABEL, weekKey, weekStart } from './weeks.ts';

const MEALS: MealType[] = ['breakfast', 'lunch', 'dinner'];
const PICK_ORDER: MealType[] = ['dinner', 'lunch', 'breakfast'];
const HINT_ID = 'meal-drag-hint';

export default function Wide() {
  const now = today();
  usePageHeader({ title: 'Meals', fill: true });
  const query = current.value.query;
  const dayQ = query.get('day');
  const mealQ = query.get('meal');
  const weekQ = query.get('week');
  const explicit = isDay(dayQ) && MEALS.includes(mealQ as MealType);
  const selDay = isDay(dayQ) ? dayQ : now;
  const week = useQuery<MealsResponse>(weekKey(weekStart(selDay)));
  const entries = week.data.value?.entries;

  let selected: MealEntry | undefined;
  let selMeal: MealType = explicit ? (mealQ as MealType) : 'dinner';
  if (explicit) {
    const pos = Number(query.get('pos') ?? 0) || 0;
    selected = entries?.find((e) => e.date === selDay && e.meal === selMeal && e.position === pos);
  } else {
    for (const m of PICK_ORDER) {
      selected = entries?.find((e) => e.date === now && e.meal === m && e.position === 0);
      if (selected) break;
    }
  }
  if (selected) selMeal = selected.meal;
  const selId = selected ? `${selected.date}|${selected.meal}|${selected.position}` : null;

  const [add, setAdd] = useState<{ date: string; meal: MealType; el: HTMLElement } | null>(null);
  const openAdd = (date: string, meal: MealType, el: HTMLElement) => setAdd({ date, meal, el });
  const loading = entries === undefined && !week.error.value;

  return (
    <div class={styles.wide}>
      <span id={HINT_ID} class={styles.hint}>
        Press and hold to move
      </span>
      <div class={styles.toolbar}>
        <Button onClick={() => (jumpToToday.value += 1)}>Today</Button>
        <div class={styles.grow} />
        <Button href="/recipes" icon="book-open">
          Recipes
        </Button>
        <Button variant="primary" icon="plus" onClick={(e) => openAdd(selected?.date ?? selDay, selMeal, e.currentTarget as HTMLElement)}>
          Add
        </Button>
      </div>
      <div class={styles.split}>
        <Schedule
          now={now}
          sel={selId}
          anchor={isDay(weekQ) ? weekQ : now}
          needDay={explicit ? selDay : null}
          adding={add ? `${add.date}|${add.meal}` : null}
          onAdd={openAdd}
        />
        <div class={styles.detail} aria-label="Selected meal">
          {loading ? (
            <Skeleton height={320} radius={20} />
          ) : (
            <MealDetail
              entry={selected}
              addLabel={`Add ${MEAL_LABEL[selMeal].toLowerCase()} for ${dayLabel(selDay)}`}
              onAdd={(el) => openAdd(selDay, selMeal, el)}
            />
          )}
        </div>
      </div>
      {add ? <AddMealPopover date={add.date} meal={add.meal} anchor={add.el} onClose={() => setAdd(null)} /> : null}
    </div>
  );
}
