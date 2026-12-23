import type { Check, Feature, Step, Target } from 'featuremap';
import { personVars } from '../../packages/ui/src/person.ts';

// The colours the example household stores for its members (household.example.json, which e2e seeds). A card paints the palette's
// tone of the stored colour (packages/ui/src/person.ts), so the expectation is read from the palette, not written as a hex value.
const MORGAN_STORED = '#3D74F2';
const FELIX_STORED = '#F0A01A';
/** The --c a card carries for a member stored with `stored`, as a case-blind pattern (the hex is compared as the page writes it). */
const toneOf = (stored: string): string => personVars(stored)['--c'].replace(/[A-Za-z]/g, (ch) => `[${ch.toLowerCase()}${ch.toUpperCase()}]`);

// The pinned clock is Mon 2026-10-12 15:20 America/Toronto; fixtures/calendar.json has the events of that week.
const SRC = ['packages/core/web/src/screens/calendar/**', 'packages/core/web/src/shell/ControlRow.tsx', 'packages/core/worker/src/routes/calendar.ts', 'packages/core/worker/src/calendar/**', 'e2e/features/calendar.ts', 'e2e/actions/calendar.ts'];
const phone = ['phone'];
const wide = ['tablet'];

/** A new event for a flow to open or edit: nobody on it (the Family lane), on a day with room, removed again when the flow ends. */
const makeEvent = (title: string, day: string, from: string, to: string, extra: Record<string, unknown> = {}): Step => ({
  api: {
    method: 'POST',
    path: '/api/calendar/events',
    body: { title, all_day: false, start: `${day}T${from}:00-04:00`, end: `${day}T${to}:00-04:00`, member_ids: [], location: null, notes: null, rrule: null, added_by: 'morgan', ...extra },
    as: 'ev',
  },
  undo: [{ api: { method: 'DELETE', path: '/api/calendar/events/{ev.id}?scope=all' } }],
});

const eventButton = (title: string): Target => ({ role: 'button', name: title });
const sheet = (name: string): Target => ({ role: 'dialog', name, exact: true });
const editSheet = sheet('Edit event');
const newSheet = sheet('New event');
const inEdit = (t: Target): Target => ({ ...t, in: editSheet });
const inNew = (t: Target): Target => ({ ...t, in: newSheet });
const viewGroup: Target = { role: 'group', name: 'Calendar view' };
const filterSheet: Target = { role: 'dialog', name: 'Show calendars of' };

/** A dated to-do on the Weekend list, removed again when the flow ends. */
const makeTask = (title: string, due: string): Step => ({
  api: { method: 'POST', path: '/api/lists/weekend/items', body: { title, due }, as: 'task' },
  undo: [{ api: { method: 'DELETE', path: '/api/lists/weekend/items/{task.id}' } }],
});
const todoButton = (title: string): Target => ({ role: 'button', name: `To-do: ${title}`, exact: true });

const weekChecks: Check[] = [{ visible: { role: 'region', name: 'Monday, October 12', exact: true } }, { visible: eventButton('3:45 PM Piano lesson') }];

export const calendar: Feature[] = [
  {
    id: 'calendar',
    title: 'Calendar',
    description: 'The family calendar in four views (Day, Week, Month, Schedule) with a view switcher, previous/next/Today, a person filter and an event sheet. /calendar opens the view used last (Schedule until one is picked). A member\'s birthday shows in every view as a read-only card with its age (not an event sheet).',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/calendar/week' }],
    states: { default: { about: 'the week of Mon Oct 12' } },
    checks: [{ url: '/calendar/week' }, { visible: { role: 'region', name: 'Monday, October 12', exact: true } }],
    flows: [
      {
        name: 'switches view from the wide view switcher',
        about: 'Wide screens: the Day / Week / Month / Schedule links above the grid; the current one is marked and the URL follows.',
        layouts: wide,
        ops: [
          { goto: '/calendar/week' },
          { attr: { target: { role: 'link', name: 'Week', exact: true, in: viewGroup }, name: 'aria-current', equals: 'page' } },
          { tap: { role: 'link', name: 'Month', exact: true, in: viewGroup } },
          { url: '/calendar/month' },
          { attr: { target: { role: 'link', name: 'Month', exact: true, in: viewGroup }, name: 'aria-current', equals: 'page' } },
          { tap: { role: 'link', name: 'Schedule', exact: true, in: viewGroup } },
          { url: '/calendar/schedule' },
          { tap: { role: 'link', name: 'Day', exact: true, in: viewGroup } },
          { url: '/calendar/day' },
          { visible: { role: 'heading', name: 'Monday, October 12', exact: true } },
        ],
      },
      {
        name: 'switches view from the phone menu chip',
        about: 'Phone: the control row\'s menu chip ("Calendar view: Week") opens a radio menu; picking a view navigates.',
        layouts: phone,
        ops: [
          { goto: '/calendar/week' },
          { tap: { role: 'button', name: '/^Calendar view:/' } },
          { visible: { role: 'menuitemradio', name: 'Month' } },
          { tap: { role: 'menuitemradio', name: 'Month' } },
          { url: '/calendar/month' },
          { visible: { role: 'button', name: 'Calendar view: Month' } },
        ],
      },
      {
        name: 'opens the view used last',
        about: '/calendar redirects to the last view chosen on this device.',
        ops: [{ goto: '/calendar/month' }, { visible: { role: 'link', name: 'Monday, October 12', exact: true } }, { goto: '/calendar' }, { visible: { role: 'link', name: 'Monday, October 12', exact: true } }, { visible: { role: 'button', name: '/^Calendar view: Month/' }, layouts: phone }],
      },
    ],
  },
  {
    id: 'calendar.navigation',
    title: 'Previous, next, Today and ?date=',
    description: 'Previous/Next move by a day, week or month; Today returns to the present period (a Today chip appears on the phone only while away from it); the day on screen is the `date` in the URL.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/calendar/week' }],
    states: { default: {} },
    checks: [{ visible: { role: 'button', name: 'Next', exact: true } }, { visible: { role: 'button', name: 'Previous', exact: true } }],
    flows: [
      {
        name: 'week: next, previous and Today follow the URL',
        ops: [
          { goto: '/calendar/week' },
          { tap: { role: 'button', name: 'Next', exact: true } },
          { url: '/calendar/week?date=2026-10-19' },
          { visible: { role: 'region', name: 'Monday, October 19', exact: true } },
          { tap: { role: 'button', name: 'Previous', exact: true } },
          { tap: { role: 'button', name: 'Previous', exact: true } },
          { url: '/calendar/week?date=2026-10-05' },
          { visible: { role: 'region', name: 'Monday, October 5', exact: true } },
          { tap: { role: 'button', name: 'Today', exact: true } },
          { url: '/calendar/week' },
          { visible: { role: 'region', name: 'Monday, October 12', exact: true } },
        ],
      },
      {
        name: 'phone: the Today chip only shows away from today',
        layouts: phone,
        ops: [
          { goto: '/calendar/week' },
          { notVisible: { role: 'button', name: 'Today', exact: true } },
          { tap: { role: 'button', name: 'Next', exact: true } },
          { visible: { role: 'button', name: 'Today', exact: true } },
          { tap: { role: 'button', name: 'Today', exact: true } },
          { url: '/calendar/week' },
          { notVisible: { role: 'button', name: 'Today', exact: true } },
        ],
      },
      {
        name: 'day and month step by their own unit; ?date= opens a given day',
        layouts: phone,
        ops: [
          { goto: '/calendar/day?date=2026-10-14' },
          { visible: { text: 'Science museum trip' } },
          { tap: { role: 'button', name: 'Next', exact: true } },
          { url: '/calendar/day?date=2026-10-15' },
          { visible: { text: 'Piano lesson' } },
          { goto: '/calendar/month?date=2026-10-14' },
          { text: 'October 2026' },
          { tap: { role: 'button', name: 'Next', exact: true } },
          { url: '/calendar/month?date=2026-11-14' },
          { text: 'November 2026' },
          { tap: { role: 'button', name: 'Previous', exact: true } },
          { text: 'October 2026' },
        ],
      },
    ],
  },
  {
    id: 'calendar.week',
    title: 'Week view',
    description: 'Seven day cards, Monday first, today marked. Each card lists all-day events then timed ones (time, title, place) in the member\'s colour; a busy day on wide screens shows "+N more" which opens that day. The phone lists every event.',
    routes: ['/calendar/week'],
    owns: SRC,
    reach: [{ goto: '/calendar/week' }],
    states: { default: { about: 'Oct 12 – 18', checks: weekChecks } },
    checks: [{ visible: { role: 'region', name: 'Sunday, October 18', exact: true } }, { visible: eventButton('Garbage + recycling') }],
    flows: [
      {
        name: 'a birthday is a read-only card, not a button',
        about: 'Tuesday Oct 20: Nora turns 7. The card has no button role, so tapping it opens no sheet.',
        ops: [{ goto: '/calendar/week?date=2026-10-20' }, { visible: { text: 'Nora’s birthday' } }, { visible: { text: 'turns 7' } }, { count: { role: 'button', name: '/birthday/', n: 0 } }],
      },
      {
        name: 'wide: +N more opens the day',
        about: 'Monday has more events than a card lists on wide screens; its "+N more" link goes to the Day view.',
        layouts: wide,
        ops: [{ goto: '/calendar/week' }, { visible: { role: 'link', name: '/^\\+\\d+ more$/' } }, { tap: { role: 'link', name: '/^\\+\\d+ more$/' } }, { url: '/calendar/day' }, { visible: { text: 'Bath + books' } }],
      },
      {
        name: 'events carry their member\'s colour; a multi-day event says which day it is',
        about: 'Morgan\'s parent-teacher call (Morgan first on it) is blue and Felix\'s piano lesson is amber (the card\'s --c). Monday\'s drop-off is already past at 3:20 PM, so the wide card does not list it.',
        ops: [
          { goto: '/calendar/week' },
          { style: { target: eventButton('3:45 PM Piano lesson'), prop: '--c', matches: toneOf(FELIX_STORED) } },
          { style: { target: eventButton('/Parent–teacher call/'), prop: '--c', matches: toneOf(MORGAN_STORED) } },
          { visible: { role: 'region', name: 'Wednesday, October 14', exact: true } },
          { visible: { text: 'Day 2/3', in: { role: 'region', name: 'Wednesday, October 14', exact: true } } },
        ],
      },
    ],
  },
  {
    id: 'calendar.day',
    title: 'Day view',
    description: 'One day as a timeline (7 AM to 9 PM, wider if needed): a column per person with a calendar plus Family, all-day events on top, event blocks sized by length, side by side where they overlap (a "+N" opens the schedule) and a now line today.',
    routes: ['/calendar/day'],
    owns: SRC,
    reach: [{ goto: '/calendar/day' }],
    states: {
      default: { about: 'today, Mon Oct 12', checks: [{ visible: eventButton('Piano lesson') }, { visible: eventButton('Dentist') }] },
    },
    checks: [{ visible: { text: 'Family' } }, { visible: { text: '8 AM' } }],
    flows: [
      {
        name: 'a birthday is a read-only all-day card with its age',
        about: 'Tuesday Oct 20: Morgan turns 43. All-day, in Morgan\'s colour, not a button.',
        ops: [{ goto: '/calendar/day?date=2026-10-20' }, { visible: { text: 'Morgan’s birthday' } }, { visible: { text: 'turns 43' } }, { count: { role: 'button', name: '/birthday/', n: 0 } }],
      },
      {
        name: 'a person\'s column holds their events; hiding the person drops the column',
        about: 'Dentist (Nora and Jamie) shows in Jamie\'s column (Nora has no calendar); hiding Jamie drops her column and the event with it.',
        ops: [
          { goto: '/calendar/day' },
          { count: { role: 'button', name: 'Dentist', n: 1 } },
          { tap: { role: 'button', name: '/^Filter calendars/' } },
          { tap: { role: 'button', name: 'Jamie', exact: true, in: filterSheet } },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet } },
          { count: { role: 'button', name: 'Dentist', n: 0 } },
          { tap: { role: 'button', name: '/Clear filter/' } },
          { count: { role: 'button', name: 'Dentist', n: 1 } },
        ],
      },
    ],
  },
  {
    id: 'calendar.schedule',
    title: 'Schedule view',
    description: 'A list of days from the day on screen, each under a header, days with nothing skipped; two weeks more load as the end comes into view. No previous/next: the view starts from the date.',
    routes: ['/calendar/schedule'],
    owns: SRC,
    reach: [{ goto: '/calendar/schedule' }],
    states: { default: { about: 'from today', checks: [{ visible: { role: 'region', name: 'Mon, Oct 12', exact: true } }, { visible: eventButton('Dentist') }] } },
    checks: [{ visible: { role: 'region', name: 'Tue, Oct 13', exact: true } }],
    flows: [
      {
        name: 'starts from the date in the URL and has no previous/next',
        layouts: phone,
        ops: [
          { goto: '/calendar/schedule?date=2026-10-20' },
          { visible: { role: 'region', name: 'Tue, Oct 20', exact: true } },
          { notVisible: { role: 'region', name: 'Mon, Oct 12', exact: true } },
          { visible: eventButton('Lunch meeting') },
          { count: { role: 'button', name: 'Previous', exact: true, n: 0 } },
          { count: { role: 'button', name: 'Next', exact: true, n: 0 } },
        ],
      },
      {
        name: 'a birthday is a read-only card in the list',
        ops: [{ goto: '/calendar/schedule?date=2026-10-20' }, { visible: { text: 'Nora’s birthday' } }, { visible: { text: 'turns 7' } }, { count: { role: 'button', name: '/birthday/', n: 0 } }],
      },
      {
        name: 'wide: the toolbar says where the list starts',
        layouts: wide,
        ops: [{ goto: '/calendar/schedule' }, { text: 'From today' }, { goto: '/calendar/schedule?date=2026-10-20' }, { text: 'From Tue, Oct 20' }],
      },
    ],
  },
  {
    id: 'calendar.month',
    title: 'Month view',
    description: 'The month grid: each week a row of day cells with event bars (multi-day events as one bar, timed events as one-liners) and "+N" for the rest. Wide: a day number opens that day. Phone: tapping a day selects it and its events list under the grid.',
    routes: ['/calendar/month'],
    owns: SRC,
    reach: [{ goto: '/calendar/month' }],
    states: {
      default: { about: 'October 2026', checks: [{ visible: { text: 'October 2026' } }, { visible: { role: 'link', name: 'Monday, October 12', exact: true } }, { count: { text: '/^\\+\\d+/', min: 1 } }] },
    },
    checks: [{ visible: { role: 'link', name: 'Saturday, October 31', exact: true } }],
    flows: [
      {
        name: 'phone: a day selects and lists its events',
        layouts: phone,
        ops: [
          { goto: '/calendar/month' },
          { tap: { role: 'link', name: 'Wednesday, October 14', exact: true } },
          { url: '/calendar/month?date=2026-10-14' },
          { attr: { target: { role: 'link', name: 'Wednesday, October 14', exact: true }, name: 'aria-current', equals: 'date' } },
          { visible: { role: 'button', name: 'Science museum trip', in: { role: 'region', name: 'Wednesday, October 14', exact: true } } },
          { tap: { role: 'link', name: 'Friday, October 16', exact: true } },
          { visible: { role: 'button', name: 'Flight home', in: { role: 'region', name: 'Friday, October 16', exact: true } } },
          { notVisible: { role: 'button', name: 'Science museum trip' } },
        ],
      },
      {
        // a birthday is a read-only bar with its age: text only, never a button (on phone and tablet the bar is not tappable)
        name: 'a birthday shows its name and age in the grid, and is not a button',
        ops: [
          { goto: '/calendar/month?date=2026-10-20' },
          { visible: { text: 'Nora turns 7' } },
          { count: { role: 'button', name: '/turns 7/', n: 0 } },
          { visible: { text: 'Nora’s birthday', in: { role: 'region', name: 'Tuesday, October 20', exact: true } }, layouts: phone },
          { notVisible: editSheet },
        ],
      },
      {
        name: 'phone: a day with nothing says so and offers one action, which opens New event for that day',
        layouts: phone,
        ops: [
          { goto: '/calendar/month?date=2026-10-27' },
          { text: 'Nothing on the calendar this day.' },
          { tap: { role: 'button', name: 'Add an event', exact: true } },
          { visible: { role: 'dialog', name: 'New event', exact: true } },
        ],
      },
      {
        name: 'wide: a day number opens that day',
        layouts: wide,
        ops: [{ goto: '/calendar/month' }, { tap: { role: 'link', name: 'Wednesday, October 14', exact: true } }, { url: '/calendar/day?date=2026-10-14' }, { visible: eventButton('Science museum trip') }],
      },
    ],
  },
  {
    id: 'calendar.todos',
    title: 'Dated to-dos',
    description:
      'A to-do with a due date shows on that day in the Day (a "To-dos" row under the all-day events), Week and Month views: a hollow check, its list\'s emoji and the title, apart from the events. Tapping it opens the Task sheet. Done to-dos are muted and struck through; Month shows only open ones in the grid (the phone\'s selected-day list has them all).',
    routes: [],
    owns: [...SRC, 'packages/core/web/src/screens/lists/**'],
    reach: [{ goto: '/calendar/day' }],
    states: { default: { about: 'Mon Oct 12: the seeded "Rake the front yard" is due today' } },
    checks: [{ visible: { role: 'group', name: 'To-dos due' } }, { visible: { role: 'button', name: 'To-do: Rake the front yard', exact: true } }],
    flows: [
      {
        name: 'a dated to-do shows in the Day, Week and Month views on its due day',
        about: 'A to-do due Tue Oct 27 (a quiet week) appears in all three views on that day with a "To-do: " name; the Month grid shows it as a bar.',
        ops: [
          makeTask('Call plumber {tag}', '2026-10-27'),
          { goto: '/calendar/day?date=2026-10-27' },
          { visible: { role: 'group', name: 'To-dos due' } },
          { visible: todoButton('Call plumber {tag}') },
          { goto: '/calendar/week?date=2026-10-27' },
          { visible: todoButton('Call plumber {tag}') },
          { goto: '/calendar/month?date=2026-10-27' },
          // a bar in the grid (a button with a mouse; on touch screens month bars are text, a day number opens the day)
          { visible: { text: 'Call plumber {tag}' } },
          // another day does not have it
          { goto: '/calendar/day?date=2026-10-28' },
          { count: { ...todoButton('Call plumber {tag}'), n: 0 } },
        ],
      },
      {
        name: 'tapping a to-do opens the task; Mark done mutes it in the Day view',
        ops: [
          makeTask('Mail the form {tag}', '2026-10-27'),
          { goto: '/calendar/day?date=2026-10-27' },
          { tap: todoButton('Mail the form {tag}') },
          { visible: { role: 'dialog', name: 'Task', exact: true } },
          { visible: { role: 'button', name: 'Mail the form {tag}', exact: true, in: { role: 'dialog', name: 'Task', exact: true } } },
          { tap: { role: 'button', name: 'Mark done', exact: true, in: { role: 'dialog', name: 'Task', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Task', exact: true } },
          { visible: { role: 'button', name: 'To-do: Mail the form {tag} (done)', exact: true } },
        ],
      },
      {
        name: 'a seeded to-do is on its due day',
        about: 'Nora’s soccer cleats are due Thu Oct 15.',
        ops: [{ goto: '/calendar/day?date=2026-10-15' }, { visible: todoButton('Pick up Nora’s soccer cleats') }],
      },
    ],
  },
  {
    id: 'calendar.filter',
    title: 'Person filter',
    description: 'The filter icon in the header opens "Show calendars of" (Family and each person with a calendar: a chip off hides that person\'s events). Done closes it; an active filter shows a dot on the icon and a summary chip ("3 people", "Jamie"); the chip clears it. Remembered on the device.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/calendar/week' }, { tap: { role: 'button', name: '/^Filter calendars/' } }],
    states: { default: {} },
    checks: [{ visible: filterSheet }, { visible: { role: 'button', name: 'Family', exact: true, in: filterSheet } }, { visible: { role: 'button', name: 'Done', exact: true, in: filterSheet } }, { visible: { role: 'button', name: 'Clear', exact: true, in: filterSheet } }],
    flows: [
      {
        name: 'a person is hidden from the filter sheet, shows as a chip, and the chip clears it',
        about: 'Hides Jamie (her Gym events go), summary chip "Clear filter", then clear. Wide screens open the same sheet from the header icon.',
        ops: [
          { goto: '/calendar/week' },
          { tap: { role: 'button', name: 'Filter calendars' } },
          { tap: { role: 'button', name: 'Jamie', exact: true, in: filterSheet } },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet } },
          { visible: { role: 'button', name: '/Clear filter/' } },
          { visible: { role: 'button', name: 'Filter calendars (active)' } },
          { count: { role: 'button', name: 'Gym', n: 0 } },
          { tap: { role: 'button', name: '/Clear filter/' } },
          { count: { role: 'button', name: '/Clear filter/', n: 0 } },
          { visible: eventButton('Gym') },
        ],
      },
      {
        name: 'Clear in the sheet shows everyone again',
        layouts: phone,
        ops: [
          { goto: '/calendar/week' },
          { tap: { role: 'button', name: '/^Filter calendars/' } },
          { tap: { role: 'button', name: 'Jamie', exact: true, in: filterSheet } },
          { count: { role: 'button', name: 'Gym', n: 0 } },
          { tap: { role: 'button', name: 'Clear', exact: true, in: filterSheet } },
          { visible: eventButton('Gym') },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet } },
          { notVisible: filterSheet },
        ],
      },
    ],
  },
  {
    id: 'calendar.add-event',
    title: 'Add an event',
    description: 'The New event sheet: title, who (Family or people with a calendar), start/end date and time, All day (a last-day field replaces the times), repeat, location, notes, who is adding. Wide: the Add event button; phone: the tab bar + then Event. Save adds it and toasts; problems show as an alert and keep the sheet open.',
    routes: [],
    sheets: ['add-event'],
    owns: [...SRC, 'packages/core/web/src/shell/AddMenu.tsx'],
    reach: [{ goto: '/calendar/week' }, { tap: { role: 'button', name: 'Add', exact: true }, layouts: phone }, { tap: { role: 'button', name: '/^Event/' }, layouts: phone }, { tap: { role: 'button', name: 'Add event', exact: true }, layouts: wide }],
    states: { default: {} },
    checks: [{ visible: newSheet }, { value: { target: inNew({ label: 'Start time', exact: true }), equals: '09:00' } }, { visible: inNew({ role: 'button', name: 'Save event', exact: true }) }, { visible: inNew({ label: 'Repeat' }) }, { visible: inNew({ label: 'Location' }) }],
    flows: [
      {
        name: 'adds an event from the Add menu; it shows on Today and in the week view',
        ops: [
          { goto: '/' },
          { tap: { role: 'button', name: 'Add', exact: true } },
          { visible: { role: 'dialog', name: 'Add', exact: true } },
          { tap: { role: 'button', name: '/^Event/' } },
          { fill: { ...inNew({ label: 'Title', exact: true }), value: 'Dentist {tag}' } },
          { fill: { ...inNew({ label: 'Start time', exact: true }), value: '16:00' } },
          { fill: { ...inNew({ label: 'End time', exact: true }), value: '17:00' } },
          { tap: inNew({ role: 'button', name: 'Save event', exact: true }) },
          { notVisible: newSheet },
          // Today's agenda (the event is on today, the day the Add menu opened on)
          { visible: { text: 'Dentist {tag}', exact: true, in: { role: 'main' } } },
          // the Calendar link opens the last used view (the schedule until one is chosen)
          { tap: { role: 'link', name: 'Calendar', exact: true, in: { role: 'navigation', name: 'Main' } } },
          { visible: { text: 'Dentist {tag}', exact: true, in: { role: 'main' } } },
          // the week view: the event card for Monday shows the time and the title
          { goto: '/calendar/week' },
          { visible: eventButton('/4:00 PM Dentist {tag}/') },
        ],
        cleanup: [{ do: { name: 'calendar.deleteTitled', args: { title: 'Dentist {tag}' } } }],
      },
      {
        name: 'a title is required; the sheet stays open with the problem',
        layouts: phone,
        ops: [
          { goto: '/calendar/week' },
          { tap: { role: 'button', name: 'Add', exact: true } },
          { tap: { role: 'button', name: '/^Event/' } },
          { tap: inNew({ role: 'button', name: 'Save event', exact: true }) },
          { visible: inNew({ role: 'alert', hasText: 'Give the event a title.' }) },
          { visible: newSheet },
          { fill: { ...inNew({ label: 'Title', exact: true }), value: 'x' } },
          { fill: { ...inNew({ label: 'Start time', exact: true }), value: '18:00' } },
          { fill: { ...inNew({ label: 'End time', exact: true }), value: '17:00' } },
          { tap: inNew({ role: 'button', name: 'Save event', exact: true }) },
          { visible: inNew({ role: 'alert', hasText: 'The end is before the start.' }) },
          { tap: inNew({ role: 'button', name: 'Cancel', exact: true }) },
          { notVisible: newSheet },
        ],
      },
      {
        name: 'All day swaps the times for a last-day field',
        layouts: phone,
        ops: [
          { goto: '/calendar/week' },
          { tap: { role: 'button', name: 'Add', exact: true } },
          { tap: { role: 'button', name: '/^Event/' } },
          { visible: inNew({ label: 'Start time', exact: true }) },
          { notVisible: inNew({ label: 'Last day', exact: true }) },
          { tap: inNew({ role: 'switch', name: 'All day' }) },
          { notVisible: inNew({ label: 'Start time', exact: true }) },
          { visible: inNew({ label: 'Last day', exact: true }) },
          { tap: inNew({ role: 'switch', name: 'All day' }) },
          { visible: inNew({ label: 'End time', exact: true }) },
          { tap: inNew({ role: 'button', name: 'Cancel', exact: true }) },
        ],
      },
      {
        name: 'who, repeat, location and notes are saved with the event',
        about: 'An all-day, weekly event for Felix with a place and a note; reopened, the sheet shows all of it.',
        layouts: phone,
        ops: [
          { goto: '/calendar/schedule?date=2026-10-17' },
          { tap: { role: 'button', name: 'Add', exact: true } },
          { tap: { role: 'button', name: '/^Event/' } },
          { fill: { ...inNew({ label: 'Title', exact: true }), value: 'Craft {tag}' } },
          { tap: inNew({ role: 'button', name: 'Felix', exact: true }) },
          { tap: inNew({ role: 'switch', name: 'All day' }) },
          { select: { ...inNew({ label: 'Repeat' }), value: 'WEEKLY' } },
          { fill: { ...inNew({ label: 'Location' }), value: 'Library {tag}' } },
          { fill: { ...inNew({ label: 'Notes' }), value: 'Bring glue' } },
          { tap: inNew({ role: 'button', name: 'Save event', exact: true }) },
          { notVisible: newSheet },
          { visible: eventButton('Craft {tag}') },
          { tap: eventButton('Craft {tag}') },
          { visible: editSheet },
          { value: { target: inEdit({ label: 'Location' }), equals: 'Library {tag}' } },
          { value: { target: inEdit({ label: 'Notes' }), equals: 'Bring glue' } },
          { value: { target: inEdit({ label: 'Repeat' }), equals: 'WEEKLY' } },
          { checked: inEdit({ role: 'switch', name: 'All day' }) },
          { visible: inEdit({ text: 'Changes apply to every repeat of this event.' }) },
          { tap: inEdit({ role: 'button', name: 'Cancel', exact: true }) },
        ],
        cleanup: [{ do: { name: 'calendar.deleteTitled', args: { title: 'Craft {tag}', from: '2026-10-17', to: '2026-10-17' } } }],
      },
    ],
  },
  {
    id: 'calendar.edit-event',
    title: 'Edit and delete an event',
    description: 'Tapping an event in any view opens the same sheet as Edit event (a repeating event is edited and deleted as a whole series, with a note and a confirmation that says so). Delete always asks first; the views update at once and a toast says Event deleted.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/calendar/week' }, makeEvent('Open {tag}', '2026-10-17', '08:00', '09:00'), { goto: '/calendar/day?date=2026-10-17' }, { tap: eventButton('Open {tag}') }],
    states: { default: {} },
    checks: [{ visible: editSheet }, { value: { target: inEdit({ label: 'Title', exact: true }), equals: 'Open {tag}' } }, { visible: inEdit({ role: 'button', name: 'Delete', exact: true }) }],
    flows: [
      {
        name: 'edits the event time, then deletes it; Day, Week and Month all reflect each change',
        ops: [
          { goto: '/calendar/month?date=2026-10-14' },
          { do: { name: 'calendar.monthTotal', args: { day: '2026-10-14', min: 1 } } },
          { do: { name: 'calendar.monthTotal', args: { day: '2026-10-14' }, as: 'before' } },
          makeEvent('Soccer {tag}', '2026-10-14', '16:00', '17:00'),
          // Week: open the event, move it to 5:30 to 6:30 PM
          { goto: '/calendar/week' },
          { tap: eventButton('/4:00 PM Soccer {tag}/') },
          { fill: { ...inEdit({ label: 'Start time', exact: true }), value: '17:30' } },
          { fill: { ...inEdit({ label: 'End time', exact: true }), value: '18:30' } },
          { tap: inEdit({ role: 'button', name: 'Save event', exact: true }) },
          { notVisible: editSheet },
          { visible: eventButton('/5:30 PM Soccer {tag}/') },
          // Day: the block sits lower on the timeline than it did at 4:00
          { goto: '/calendar/day?date=2026-10-14' },
          { visible: eventButton('/Soccer {tag}/') },
          { measure: { as: 'top', what: 'styleTop', target: eventButton('/Soccer {tag}/') } },
          { compare: { a: '{top}', op: '>', b: 0 } },
          // Month: the day has one more event in the grid
          { goto: '/calendar/month?date=2026-10-14' },
          { do: { name: 'calendar.monthTotal', args: { day: '2026-10-14', equals: '{before+1}' } } },
          // delete from Day: the sheet asks once more before it removes every repeat
          { goto: '/calendar/day?date=2026-10-14' },
          { tap: eventButton('/Soccer {tag}/') },
          { tap: inEdit({ role: 'button', name: 'Delete', exact: true }) },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: '/^Delete (every repeat|.+)\\?$/' } } },
          { notVisible: editSheet },
          { visible: { role: 'status', hasText: 'Event deleted' } },
          { count: { role: 'button', name: '/Soccer {tag}/', n: 0 } },
          { goto: '/calendar/week' },
          { count: { role: 'button', name: '/Soccer {tag}/', n: 0 } },
          { goto: '/calendar/month?date=2026-10-14' },
          { do: { name: 'calendar.monthTotal', args: { day: '2026-10-14', equals: '{before}' } } },
        ],
        cleanup: [{ do: { name: 'calendar.deleteTitled', args: { title: 'Soccer {tag}', from: '2026-10-14', to: '2026-10-14' } } }],
      },
      {
        name: 'opens from every view',
        about: 'The same event opens from Day, Week, Schedule and (phone) Month, titled Edit event.',
        ops: [
          makeEvent('Open {tag}', '2026-10-17', '08:00', '09:00'),
          { goto: '/calendar/day?date=2026-10-17' },
          { tap: eventButton('Open {tag}') },
          { visible: editSheet },
          { tap: inEdit({ role: 'button', name: 'Cancel', exact: true }) },
          { goto: '/calendar/week?date=2026-10-17' },
          { tap: eventButton('/8:00 AM Open {tag}/') },
          { visible: editSheet },
          { tap: inEdit({ role: 'button', name: 'Cancel', exact: true }) },
          { goto: '/calendar/schedule?date=2026-10-17' },
          { tap: eventButton('Open {tag}') },
          { visible: editSheet },
          { tap: inEdit({ role: 'button', name: 'Cancel', exact: true }) },
          { goto: '/calendar/month?date=2026-10-17' },
          { tap: eventButton('Open {tag}'), layouts: phone },
          { visible: editSheet, layouts: phone },
          { tap: inEdit({ role: 'button', name: 'Cancel', exact: true }), layouts: phone },
          { notVisible: editSheet },
        ],
      },
      {
        name: 'a planned meal opens meal planning, not the event sheet',
        about: 'A meal event links to its slot on the Meals screen.',
        ops: [
          { api: { method: 'PATCH', path: '/api/household', body: { meals_to_calendar: true, meals_calendar_slots: ['breakfast'] } }, undo: [{ api: { method: 'PATCH', path: '/api/household', body: { meals_to_calendar: false, meals_calendar_slots: ['dinner'] } } }] },
          { api: { method: 'PUT', path: '/api/meals/2026-10-30/breakfast', body: { free_text: 'Waffles {tag}' }, status: 201 }, undo: [{ api: { method: 'DELETE', path: '/api/meals/2026-10-30/breakfast' } }] },
          { goto: '/calendar/day?date=2026-10-30' },
          { tap: eventButton('/Waffles {tag}/') },
          { url: '/meals?day=2026-10-30&meal=breakfast' },
          { notVisible: editSheet },
        ],
      },
      {
        name: 'deleting a repeating event asks about every repeat; Cancel keeps it',
        layouts: phone,
        about: 'A weekly event: the sheet notes that changes apply to every repeat, and Delete asks "Delete every repeat of this event?".',
        ops: [
          makeEvent('Weekly {tag}', '2026-10-14', '20:00', '21:00', { rrule: 'FREQ=WEEKLY' }),
          { goto: '/calendar/day?date=2026-10-14' },
          { tap: eventButton('Weekly {tag}') },
          { visible: inEdit({ text: 'Changes apply to every repeat of this event.' }) },
          { tap: inEdit({ role: 'button', name: 'Delete', exact: true }) },
          { visible: { role: 'dialog', name: 'Delete every repeat of this event?', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: { role: 'dialog', name: 'Delete every repeat of this event?', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Delete every repeat of this event?', exact: true } },
          { visible: editSheet },
          { tap: inEdit({ role: 'button', name: 'Cancel', exact: true }) },
          { visible: eventButton('Weekly {tag}') },
          { goto: '/calendar/day?date=2026-10-21' },
          { visible: eventButton('Weekly {tag}') },
        ],
      },
    ],
  },
  {
    id: 'calendar.warnings',
    title: 'Load failures, warnings and stale data',
    description: 'When the calendar cannot be loaded: a "Couldn\'t load the calendar" state with Try again. Per-calendar problems show a dismissible strip ("Showing events from N min ago", or a member\'s events left out) and data over 10 minutes old adds "Updated N min ago" (Google-backed calendars only; the mock provider reports neither).',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/calendar/week' }],
    states: { default: { about: 'healthy mock calendars: no strip, no stale note' } },
    checks: [{ notText: 'Couldn\'t load the calendar' }, { count: { role: 'status', hasText: 'Showing events from', n: 0 } }],
    flows: [
      {
        name: 'a failed load offers Try again, which loads the calendar',
        ops: [
          // the failure below is a network op: on phone it runs without the service worker (shell.withoutServiceWorker says why)
          { do: { name: 'shell.withoutServiceWorker' } },
          { goto: '/calendar/week' },
          { visible: eventButton('3:45 PM Piano lesson') },
          // the page has loaded, so the rest of the API can be held down before the failure shows: any other API answer makes the
          // app refetch the calendar on its own, and the Try again button goes while it does
          { network: { match: '/\\/api\\/(?!calendar\\/events)/', abort: true } },
          { network: { match: '**/api/calendar/events*', abort: true } },
          // the next week is a range the app has not loaded: its request fails
          { tap: { role: 'button', name: 'Next', exact: true } },
          { visible: { text: "Couldn't load the calendar" } },
          { visible: { role: 'button', name: 'Try again', exact: true } },
          // the calendar answers a second after Try again, so the button is still on screen to be clicked
          { network: { match: '**/api/calendar/events*', delay: 1000 } },
          { tap: { role: 'button', name: 'Try again', exact: true } },
          { visible: { role: 'region', name: 'Monday, October 19', exact: true } },
          { notText: "Couldn't load the calendar" },
          { network: { match: '/\\/api\\/(?!calendar\\/events)/', off: true } },
          { network: { match: '**/api/calendar/events*', off: true } },
        ],
      },
    ],
  },
];
