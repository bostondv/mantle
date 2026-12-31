// Meals and groceries: when meals are, whether they show on the family calendar, and where their ingredients go.
import type { ListsResponse, MealsCalendarSettings, TimedMeal, PantryResponse } from '@fd/shared';
import { peek, useQuery } from '../../../data.ts';
import { EVENT_COLORS } from '../../calendar/colors.ts';
import { HOUSEHOLD, LISTS, PANTRY, saveHousehold } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { ColourRow, FailedRow, FieldRow, Group, LinkRow, LoadingRows, SelectRow, ToggleRow } from '../rows.tsx';

const MEALS: [TimedMeal, string][] = [['breakfast', 'Breakfast'], ['lunch', 'Lunch'], ['dinner', 'Dinner']];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DEFAULTS: MealsCalendarSettings = { enabled: false, slots: ['dinner'], times: { breakfast: '08:00', lunch: '12:00', dinner: '18:00' }, color: '10' };
const COLOURS = EVENT_COLORS.map((c) => ({ value: c.id, name: c.name, hex: c.hex }));

export default function Meals({ household, isPrimary, primaryName, canSync, frame }: PageProps) {
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const pantry = useQuery<PantryResponse>(PANTRY, { poll: false });
  const cal = household.mealsCalendar ?? DEFAULTS;
  // among adults the primary's to change; an allowed frame may too (the family's own screen)
  const mayBind = isPrimary || frame;
  /** The settings as they stand, with a change still on its way to the server. */
  const latest = () => peek<PageProps['household']>(HOUSEHOLD)?.mealsCalendar ?? DEFAULTS;

  const saveTime = async (meal: TimedMeal, time: string) => {
    if (!TIME.test(time)) return false;
    // the Worker takes the three times together
    const times = { ...latest().times, [meal]: time };
    return saveHousehold({ meal_times: times }, { mealsCalendar: { ...latest(), times } }, 'Meal times saved');
  };
  const show = (enabled: boolean) => void saveHousehold({ meals_to_calendar: enabled }, { mealsCalendar: { ...latest(), enabled } }, enabled ? 'Meals show on the calendar' : 'Meals are off the calendar');
  const toggle = (meal: TimedMeal, on: boolean) => {
    const slots = MEALS.map(([m]) => m).filter((m) => (m === meal ? on : latest().slots.includes(m)));
    // no meal left to show is the same as off
    if (!slots.length) return show(false);
    void saveHousehold({ meals_calendar_slots: slots }, { mealsCalendar: { ...latest(), slots } }, 'Meals on the calendar saved');
  };

  const rows = lists.data.value?.lists;
  const staples = pantry.data.value?.items.length;
  return (
    <>
      <Group title="Meal times">
        {MEALS.map(([meal, label]) => (
          <FieldRow key={meal} type="time" title={label} value={cal.times[meal]} onSave={(time) => saveTime(meal, time)} />
        ))}
      </Group>
      {household.mealsCalendar && canSync ? (
        <Group title="On the calendar" note={mayBind ? undefined : `Only ${primaryName} can change this.`}>
          <ToggleRow title="Show meals on the calendar" sub="Each planned meal, at its time" checked={cal.enabled} disabled={!mayBind} onChange={show} />
          {cal.enabled ? (
            <>
              {MEALS.map(([meal, label]) => (
                <ToggleRow key={meal} title={label} label={`${label} on the calendar`} checked={cal.slots.includes(meal)} disabled={!mayBind} onChange={(on) => toggle(meal, on)} />
              ))}
              <ColourRow title="Colour" value={cal.color} colours={COLOURS} disabled={!mayBind} onValue={(color) => void saveHousehold({ meals_color: color }, { mealsCalendar: { ...latest(), color } }, 'Meal colour saved')} />
            </>
          ) : null}
        </Group>
      ) : null}
      <Group title="Groceries">
        {rows ? (
          <SelectRow
            title="Grocery list"
            sub="Meal ingredients go here"
            value={household.groceryList}
            options={[...(household.groceryList ? [] : [{ value: '', label: 'Choose a list' }]), ...rows.map((l) => ({ value: l.id, label: l.title }))]}
            onValue={(v) => v && void saveHousehold({ grocery_list: v }, { groceryList: v }, 'Grocery list saved')}
          />
        ) : lists.error.value ? (
          <FailedRow what="your lists" retry={() => void lists.refresh()} />
        ) : (
          <LoadingRows n={1} />
        )}
        <LinkRow href="/settings/meals/pantry" title="Pantry staples" sub="Left unticked when you shop" value={staples} />
      </Group>
    </>
  );
}
