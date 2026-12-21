// Phone Meals: the same schedule list as the wide screen's left column, full width, and the selected meal's detail as its own
// screen (/meals?day=2026-10-16&meal=dinner[&pos=1]) with a back button to the list. The page scrolls (not an inner list).
import { useEffect, useState } from 'preact/hooks';
import type { MealsResponse, MealType } from '@fd/shared';
import { Button, EmptyState, Skeleton } from '@fd/ui';
import { today } from '../../clock.ts';
import { useQuery } from '../../data.ts';
import { current, navigate } from '../../router.ts';
import { openSheet } from '../../sheets.ts';
import { usePageHeader } from '../../shell/header.ts';
import { MealDetail } from './MealDetail.tsx';
import { setReturnDay, takeReturnDay } from './plan.ts';
import styles from './Meals.module.css';
import { jumpToToday, Schedule } from './Schedule.tsx';
import { dayLabel, isDay, MEAL_LABEL, weekKey, weekStart } from './weeks.ts';

const MEALS: MealType[] = ['breakfast', 'lunch', 'dinner'];
const HINT_ID = 'meal-drag-hint';

export default function Narrow() {
  // leaving Meals forgets the day to come back to (the Recipes picker sets it again on its way back)
  useEffect(() => () => setReturnDay(null), []);
  const query = current.value.query;
  const day = query.get('day');
  const meal = query.get('meal');
  if (isDay(day) && MEALS.includes(meal as MealType)) return <PhoneDetail day={day} meal={meal as MealType} pos={Number(query.get('pos') ?? 0) || 0} />;
  return <PhoneList />;
}

function PhoneList() {
  const now = today();
  const weekQ = current.value.query.get('week');
  // read once: the day to come back to (a later render must not move the list)
  const [back] = useState(takeReturnDay);
  usePageHeader({
    title: 'Meals',
    phoneActions: [
      { icon: 'calendar', label: 'Today', onClick: () => (jumpToToday.value += 1) },
      { icon: 'book-open', label: 'Recipes', href: '/recipes' },
    ],
  });
  return (
    <>
      <span id={HINT_ID} class={styles.hint}>
        Press and hold to move
      </span>
      <Schedule
        doc
        now={now}
        sel={null}
        anchor={back ?? (isDay(weekQ) ? weekQ : now)}
        needDay={back}
        adding={null}
        onAdd={(date, meal) => openSheet('add-meal', { date, meal })}
      />
    </>
  );
}

function PhoneDetail({ day, meal, pos }: { day: string; meal: MealType; pos: number }) {
  setReturnDay(day);
  const week = useQuery<MealsResponse>(weekKey(weekStart(day)));
  const entry = week.data.value?.entries.find((e) => e.date === day && e.meal === meal && e.position === pos);
  const loading = week.data.value === undefined && !week.error.value;
  const failed = week.data.value === undefined && !!week.error.value;
  usePageHeader({ title: entry?.title ?? `${MEAL_LABEL[meal]} · ${dayLabel(day)}`, back: '/meals' });
  if (failed) {
    return (
      <EmptyState icon="wifi" title="Couldn’t load this meal" action={<Button variant="primary" onClick={() => void week.refresh()}>Try again</Button>}>
        Check the connection and try again.
      </EmptyState>
    );
  }
  return (
    <div class={styles.phoneDetail}>
      {loading ? (
        <Skeleton height={320} radius={20} />
      ) : (
        <MealDetail
          entry={entry}
          addLabel={`Add ${MEAL_LABEL[meal].toLowerCase()} for ${dayLabel(day)}`}
          onAdd={() => openSheet('add-meal', { date: day, meal })}
          onRemoved={() => navigate('/meals', { replace: true })}
        />
      )}
    </div>
  );
}
