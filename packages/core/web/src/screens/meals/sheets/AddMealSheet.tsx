// Phones: the add menu as a bottom sheet. Opened with { date?, meal?, entryId? } (the + tab, an empty slot, or a note to edit).
import type { MealEntry, MealsResponse, MealType } from '@fd/shared';
import { Sheet } from '@fd/ui';
import { today } from '../../../clock.ts';
import { useQuery } from '../../../data.ts';
import type { SheetProps } from '../../../sheets.ts';
import { AddMealPanel } from '../AddMeal.tsx';
import { dayLabel, isDay, weekKey, weekStart } from '../weeks.ts';

export default function AddMealSheet({ close, ...props }: SheetProps) {
  const date = isDay(props.date as string) ? (props.date as string) : today();
  const meal = (['breakfast', 'lunch', 'dinner'] as const).includes(props.meal as MealType) ? (props.meal as MealType) : 'dinner';
  const entryId = props.entryId as string | undefined;
  const step = (['note', 'leftovers', 'eatout'] as const).find((x) => x === props.step);
  const week = useQuery<MealsResponse>(weekKey(weekStart(date)), { poll: false });
  const edit: MealEntry | undefined = entryId ? week.data.value?.entries.find((e) => e.id === entryId) : undefined;
  // editing a note waits for the entry (it is in the cache already when the sheet is opened from the list)
  return (
    <Sheet title={entryId ? 'Edit note' : `Add to ${dayLabel(date)}`} onClose={close}>
      {entryId && !edit ? null : <AddMealPanel key={edit?.id ?? 'new'} date={date} meal={edit?.meal ?? meal} edit={edit} step={step} onClose={close} />}
    </Sheet>
  );
}
