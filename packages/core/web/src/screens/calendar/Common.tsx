// Pieces shared by the Day, Week, Month and Schedule views: the toolbar (view switch, prev/next/today, Add; on phones a control row), event buttons and the load status.
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { Button, Chip, EmptyState, Icon, IconButton, personStyle, Segmented, Skeleton } from '@fd/ui';
import type { SegmentedOption } from '@fd/ui';
import type { CalendarWarning, DueTask, Member } from '@fd/shared';
import type { Query } from '../../data.ts';
import { today } from '../../clock.ts';
import { useLayout } from '../../layout.ts';
import { navigate } from '../../router.ts';
import { openSheet } from '../../sheets.ts';
import { mealHref } from '../meals/weeks.ts';
import { ControlEnd, ControlRow, FilterSheet, MenuChip, SummaryChip, TextChip, type MenuOption } from '../../shell/ControlRow.tsx';
import { usePageHeader } from '../../shell/header.ts';
import { birthdayName, calHref, clearHidden, dayOfLabel, eventStyle, FAMILY, hiddenPeople, isBirthday, monthStart, shiftAnchor, startDay, startHHMM, timeLabel, togglePerson, weekStart, type Ev, type View } from './cal.ts';
import { CalWarnings, UpdatedNote } from './Freshness.tsx';
import { rememberCalendarView } from './lastView.ts';
import styles from './Common.module.css';

const VIEWS: (SegmentedOption<View> & MenuOption<View>)[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'schedule', label: 'Schedule' },
];

/** Person filter: a chip for Family and one for each person with a calendar. A chip that is off hides that person's events. */
export function PersonFilter({ people }: { people: Member[] }) {
  const off = hiddenPeople();
  return (
    <div class={styles.people} role="group" aria-label="Show calendars of">
      <Chip size="md" member={FAMILY} selected={!off.includes(FAMILY.id)} onClick={() => togglePerson(FAMILY.id)}>
        {FAMILY.name}
      </Chip>
      {people.map((m) => (
        <Chip key={m.id} size="md" member={m} selected={!off.includes(m.id)} onClick={() => togglePerson(m.id)}>
          {m.name}
        </Chip>
      ))}
    </div>
  );
}

const FILTER_SHEET = signal(false);

/** The people (and Family) whose events are hidden right now, ignoring ids of people who are gone. */
function activeOff(people: Member[]): string[] {
  const known = new Set([FAMILY.id, ...people.map((p) => p.id)]);
  return hiddenPeople().filter((id) => known.has(id));
}

/**
 * The page header of a calendar view. Wide: `title` and a filter icon (dot when someone is hidden) after it. Phone: `phoneTitle`
 * ("October 2026", "Oct 12 – 18", ...) and the same icon as a trailing button. Both open the filter sheet rendered by `CalToolbar`.
 * The view fills the height under the top bar on wide screens (`fill`; the schedule is a long list and scrolls the page instead).
 */
export function useCalHeader(title: string, phoneTitle: string, people: Member[], fill = true) {
  const phone = useLayout() === 'phone';
  const active = activeOff(people).length > 0;
  const open = () => (FILTER_SHEET.value = true);
  usePageHeader({
    title: phone ? phoneTitle : title,
    fill,
    actions: (
      <span class={styles.filterBtn}>
        <IconButton icon="list-filter" aria-label={active ? 'Filter calendars (active)' : 'Filter calendars'} aria-haspopup="dialog" onClick={open} />
        {active ? <i class={styles.filterDot} aria-hidden="true" /> : null}
      </span>
    ),
    phoneActions: [{ icon: 'list-filter', label: 'Filter calendars', haspopup: 'dialog', badge: active, onClick: open }],
  });
}

/** Which calendars are on, as one chip: "Jamie" or "2 people". */
function filterSummary(people: Member[], off: string[]): { text: string; color?: string } {
  const on = [FAMILY, ...people].filter((p) => !off.includes(p.id));
  if (on.length === 0) return { text: 'No one' };
  if (on.length === 1) return { text: on[0]!.name, color: on[0]!.color };
  return { text: `${on.length} people` };
}

const onCurrentPeriod = (view: View, anchor: string) => {
  const t = today();
  return view === 'week' ? weekStart(anchor) === weekStart(t) : view === 'month' ? monthStart(anchor) === monthStart(t) : anchor === t;
};

/**
 * Wide: view switch, prev/next/today and Add event, then the person filter. Phone: one control row (view menu chip, filter
 * summary, Today, prev/next); the filter is behind the top bar's filter icon (`useCalHeader`) and Add is in the tab bar's +.
 * Both: any calendar that did not load and the cache note. `anchor` is the day on screen; `range` the label after the buttons (wide).
 */
export function CalToolbar({ view, anchor, range, people, warnings, cachedAt }: { view: View; anchor: string; range: string; people: Member[]; warnings?: CalendarWarning[]; cachedAt?: number }) {
  const phone = useLayout() === 'phone';
  const go = (day: string) => navigate(calHref(view, day));
  const off = activeOff(people);
  const sum = off.length ? filterSummary(people, off) : null;
  useEffect(() => rememberCalendarView(view), [view]);
  const summary = sum ? (
    <SummaryChip color={sum.color} label={`Showing ${sum.text}`} onClear={clearHidden}>
      {sum.text}
    </SummaryChip>
  ) : null;
  return (
    <>
      {phone ? (
        <ControlRow>
          <MenuChip label="Calendar view" value={view} options={VIEWS} onPick={(v) => navigate(calHref(v, anchor))} />
          {summary}
          <ControlEnd>
            {onCurrentPeriod(view, anchor) ? null : <TextChip onClick={() => go(today())}>Today</TextChip>}
            {view === 'schedule' ? null : (
              <>
                <IconButton icon="chevron-left" size="sm" aria-label="Previous" onClick={() => go(shiftAnchor(view, anchor, -1))} />
                <IconButton icon="chevron-right" size="sm" aria-label="Next" onClick={() => go(shiftAnchor(view, anchor, 1))} />
              </>
            )}
          </ControlEnd>
        </ControlRow>
      ) : (
        <div class={styles.toolbar}>
          <Segmented label="Calendar view" value={view} options={VIEWS.map((v) => ({ ...v, href: calHref(v.value, anchor) }))} />
          {view === 'schedule' ? null : (
            <>
              <IconButton icon="chevron-left" aria-label="Previous" onClick={() => go(shiftAnchor(view, anchor, -1))} />
              <IconButton icon="chevron-right" aria-label="Next" onClick={() => go(shiftAnchor(view, anchor, 1))} />
            </>
          )}
          <Button onClick={() => go(today())}>Today</Button>
          <span class={styles.range}>{range}</span>
          {summary}
          <span class={styles.grow} />
          <Button variant="primary" icon="plus" onClick={() => openSheet('add-event', { date: anchor })}>
            Add event
          </Button>
        </div>
      )}
      {FILTER_SHEET.value ? (
        <FilterSheet title="Show calendars of" onClose={() => (FILTER_SHEET.value = false)} onClear={clearHidden} canClear={off.length > 0}>
          <PersonFilter people={people} />
        </FilterSheet>
      ) : null}
      <CalWarnings warnings={warnings} />
      <UpdatedNote cachedAt={cachedAt} />
    </>
  );
}

/** A planned meal's fork and knife, before its title. Other events have none. */
export function MealMark({ e }: { e: Ev }) {
  return e.kind === 'meal' ? <Icon name="utensils" class={`i ${styles.mealIcon}`} /> : null;
}

/** A birthday, read-only: not a button, so no sheet opens. A white card ringed in the person's colour, with a cake. */
export function BirthdayChip({ e }: { e: Ev }) {
  return (
    <div class={styles.birthday} style={eventStyle(e)}>
      <Icon name="cake" class={`i ${styles.cake}`} />
      <span>
        <b>{`${birthdayName(e)}’s birthday`}</b>
        {e.age !== undefined ? <small>{`turns ${e.age}`}</small> : null}
      </span>
    </div>
  );
}

/** A planned meal opens in meal planning (its slot, else that day's week); any other event opens the sheet in edit mode. */
export function openEvent(e: Ev): void {
  if (e.kind !== 'meal') openSheet('add-event', { eventId: e.id });
  else navigate(e.meal_slot ? mealHref(e.meal_slot.date, e.meal_slot.meal) : `/meals?week=${startDay(e)}`);
}

/** One event as a coloured card. Opens as `openEvent` says; repeats are edited as a whole series. Birthdays are not editable. */
export function EventButton({ e, past, day }: { e: Ev; past?: boolean; /** the day it is shown on: a multi-day event then says "Day 2/3" */ day?: string }) {
  if (isBirthday(e)) return <BirthdayChip e={e} />;
  const dayOf = day ? dayOfLabel(e, day) : null;
  const cls = [styles.ev, e.all_day ? styles.allday : '', past ? styles.past : ''].filter(Boolean).join(' ');
  return (
    <button type="button" class={cls} style={eventStyle(e)} onClick={() => openEvent(e)}>
      {e.all_day ? null : <small data-part="when">{day && e.start.slice(0, 10) < day ? 'Continues' : timeLabel(startHHMM(e))}</small>}
      {dayOf ? <small>{dayOf}</small> : null}
      <b>
        <MealMark e={e} />
        {e.title}
      </b>
      {e.location ? <small data-part="where">{e.location}</small> : null}
    </button>
  );
}

/**
 * A dated to-do, as an all-day entry apart from the events: no fill, a hollow check circle (the list's colour) and the
 * list's emoji before the title. Ticked ones are muted and struck through. Opens the task sheet.
 */
export function TaskButton({ t }: { t: DueTask }) {
  return (
    <button
      type="button"
      class={`${styles.task}${t.completed ? ` ${styles.taskDone}` : ''}`}
      style={t.list_color ? personStyle(t.list_color) : undefined}
      aria-label={`To-do: ${t.title}${t.completed ? ' (done)' : ''}`}
      onClick={() => openSheet('list-task', { listId: t.list_id, itemId: t.id })}
    >
      <i class={styles.taskCheck} aria-hidden="true" />
      <b>
        {t.list_emoji ? <span class={styles.emo}>{t.list_emoji}</span> : null}
        {t.title}
      </b>
    </button>
  );
}

/** Loading skeleton until the first answer, or a retry when the range can't be loaded. Renders nothing once data is in. */
export function CalStatus({ q }: { q: Query<unknown> }) {
  if (q.data.value !== undefined) return null;
  if (q.error.value) {
    return (
      <EmptyState
        icon="calendar"
        title="Couldn't load the calendar"
        action={
          <Button onClick={() => void q.refresh()} icon="repeat">
            Try again
          </Button>
        }
      />
    );
  }
  return (
    <div class={styles.skel} aria-busy="true" aria-label="Loading">
      <Skeleton height={20} width="40%" />
      <Skeleton height={84} radius={16} />
      <Skeleton height={84} radius={16} />
      <div class={styles.skelFill} aria-hidden="true" />
    </div>
  );
}
