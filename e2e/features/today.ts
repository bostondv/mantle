import type { Feature } from 'featuremap';

// The app's fixed local clock is Mon 2026-10-12 15:20 America/Toronto. Times below are that day; "set" with `clock`.
const D = '2026-10-12';
const at = (hhmm: string) => `${D}T${hhmm}:00-04:00`;
const TODAY_SRC = ['packages/core/web/src/screens/today/**', 'packages/core/worker/src/today/**', 'packages/core/worker/src/routes/today.ts', 'e2e/features/today.ts'];
const now = { role: 'region', name: 'Now' } as const;

export const today: Feature[] = [
  {
    id: 'today',
    title: 'Today',
    description: 'The home screen: what is happening now, tonight\'s dinner, and the rest of the day, picked on the Worker so phones and the wall frame agree.',
    routes: ['/'],
    owns: TODAY_SRC,
    reach: [{ goto: '/' }],
    states: {
      default: { about: 'Mon 3:20 PM, the seeded day: Now, Tonight, Later today, weather, chores, On this day' },
      frame: {
        about: 'the paired wall frame: the same cards, wide, with the date as the title and the clock at the right',
        session: 'frame',
        layouts: ['tablet'],
        checks: [{ visible: { role: 'heading', name: 'Monday, October 12' } }, { text: '/3:20\\s*PM/' }],
      },
    },
    checks: [
      { visible: { role: 'img', name: 'Mantle' } },
      { visible: now },
      { visible: { role: 'region', name: 'Tonight' } },
      { visible: { role: 'region', name: 'Later today' } },
      { visible: { role: 'link', name: 'Weather', exact: true } },
      { visible: { role: 'link', hasText: 'See all' } },
      { count: { css: '[aria-busy="true"]', n: 0 } },
      { text: 'Closing up the cottage' },
    ],
    flows: [
      {
        name: 'greeting',
        about: 'phone: the wordmark is the title, with the weather chip as the trailing action, and the page heading is Today (visually hidden); wide screens (tablet, frame): the date is the title, the wordmark sits beside it and the clock at the right',
        ops: [
          { goto: '/' },
          { wait: now },
          { visible: { role: 'img', name: 'Mantle' } },
          { count: { role: 'heading', name: 'Today', exact: true, level: 1, n: 1 }, layouts: ['phone'] },
          { visible: { role: 'link', name: '/^Weather: /' }, layouts: ['phone'] },
          { visible: { role: 'heading', name: 'Monday, October 12' }, layouts: ['tablet'] },
          { text: '/3:20\\s*PM/', layouts: ['tablet'] },
          { count: { role: 'link', name: '/^Weather: /', n: 0 }, layouts: ['tablet'] },
        ],
      },
      {
        name: 'weather card opens the forecast',
        about: 'the weather card (current temperature and the next hours) is a link to /weather',
        ops: [{ goto: '/' }, { visible: { role: 'link', name: 'Weather', exact: true } }, { text: 'Feels like' }, { tap: { role: 'link', name: 'Weather', exact: true } }, { url: '/weather' }],
      },
      {
        name: 'phone weather chip opens the forecast',
        about: 'phone: the top bar trailing action carries the temperature and opens /weather',
        layouts: ['phone'],
        ops: [{ goto: '/' }, { tap: { role: 'link', name: '/^Weather: /' } }, { url: '/weather' }],
      },
      {
        name: 'chores card opens Chores',
        about: 'each household member has a progress ring; the card and its See all link go to /chores (the wide grid runs the same links, covered by the default state)',
        layouts: ['phone'],
        ops: [{ goto: '/' }, { visible: { role: 'link', hasText: 'See all' } }, { text: '/\\d of \\d/' }, { tap: { role: 'link', hasText: 'See all' } }, { url: '/chores' }],
      },
      {
        name: 'photo memory opens Photos',
        about: 'On this day shows a photo from this date in an earlier year and links to /photos',
        layouts: ['phone'],
        ops: [{ goto: '/' }, { visible: { role: 'link', hasText: 'On this day' } }, { tap: { role: 'link', hasText: 'On this day' } }, { url: '/photos' }],
      },
    ],
  },
  {
    id: 'today.now',
    title: 'Now card',
    description: 'One primary thing by priority: leave soon, start cooking, prep due, weather, an evening heads-up, else a quiet state; lower-priority things become heads-up lines (some link to the recipe to prep).',
    routes: [],
    owns: TODAY_SRC,
    reach: [{ goto: '/' }],
    states: {
      default: { about: '3:20 PM: Piano lesson at 3:45 with a place -> leave soon, with a countdown chip and two heads-up lines', checks: [{ visible: { text: 'Piano lesson' } }] },
      cook: { about: '5:55 PM: tonight\'s recipe dinner is due to start -> time to start cooking, with Start cooking / Recipe', clock: at('17:55'), scenario: 'uncooked', checks: [{ visible: { text: 'Time to start cooking' } }] },
    },
    checks: [{ visible: now }],
    flows: [
      {
        name: 'leave-soon card',
        about: 'the next event with a place gets a countdown chip from the app clock (25 minutes before 3:45 PM) and the heads-up lines under it; a prep line links to its recipe',
        ops: [
          { goto: '/' },
          { visible: { role: 'region', name: 'Now', has: { text: 'Piano lesson' } } },
          { text: 'in 25 min' },
          { text: 'Bring theory book' },
          { text: 'Marinate the chicken for 24 hours' },
          { text: 'Rain from 4 PM' },
          { tap: { role: 'link', name: 'Marinate the chicken', in: { role: 'region', name: 'Now' } } },
          { url: '/^\\/recipes\\/[^/]+$/' },
        ],
      },
      {
        name: 'start cooking opens cook mode',
        about: 'at 5:55 PM the Now card offers the one Start cooking (the Tonight card steps aside); it goes to the recipe\'s cook mode (no rail, no tab bar)',
        state: 'cook',
        ops: [
          { goto: '/' },
          { visible: { role: 'link', name: 'Start cooking' } },
          { count: { role: 'link', name: 'Start cooking', n: 1 } },
          { count: { role: 'region', name: 'Tonight', n: 0 } },
          { tap: { role: 'link', name: 'Start cooking' } },
          { url: '/^\\/recipes\\/[^/]+\\/cook/' },
          { count: { role: 'navigation', name: 'Main', n: 0 } },
        ],
      },
    ],
  },
  {
    id: 'today.tonight',
    title: 'Tonight card',
    description: 'Dinner, always present: the planned dish with Start cooking / Recipe, nothing planned with Plan dinner / Leftovers / Eat out, a note with Edit note, or tomorrow\'s dinner after 8 PM. It steps aside while the Now card is already Start cooking.',
    routes: [],
    owns: TODAY_SRC,
    reach: [{ goto: '/' }],
    states: {
      default: { about: 'the seeded recipe dinner: Recipe, and Start cooking until it is cooked (the cooked state depends on earlier tests, so only Recipe is checked here)', checks: [{ visible: { role: 'link', name: 'Recipe', exact: true } }] },
      'no-dinner': { about: 'nothing planned tonight', scenario: 'no-dinner', checks: [{ visible: { role: 'button', name: 'Plan dinner' } }, { visible: { role: 'button', name: 'Leftovers' } }, { visible: { role: 'button', name: 'Eat out' } }] },
      uncooked: { about: '3:20 PM with the dinner not yet cooked: Start cooking and Recipe', scenario: 'uncooked', checks: [{ visible: { role: 'link', name: 'Start cooking' } }] },
    },
    checks: [],
    flows: [
      {
        name: 'recipe link opens the dish',
        about: 'the planned dish shows its minutes, who it is with and the time; Start cooking is offered until it is cooked; Recipe opens the recipe',
        state: 'uncooked',
        ops: [
          { goto: '/' },
          { visible: { role: 'region', name: 'Tonight', has: { text: 'Sheet-pan chicken fajitas' } } },
          { text: 'Tonight · 6:30 PM with Grandma' },
          { visible: { role: 'link', name: 'Start cooking', in: { role: 'region', name: 'Tonight' } } },
          { tap: { role: 'link', name: 'Recipe', exact: true, in: { role: 'region', name: 'Tonight' } } },
          { url: '/^\\/recipes\\/[^/]+$/' },
        ],
      },
      {
        name: 'leftovers and eat out open the add-meal sheet at that step',
        about: 'with nothing planned, Leftovers opens the sheet on its leftovers step and Eat out on the restaurant step',
        state: 'no-dinner',
        ops: [
          { goto: '/' },
          { tap: { role: 'button', name: 'Leftovers' } },
          { visible: { role: 'dialog', name: '/^Add to /' } },
          { visible: { text: 'Just leftovers' } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: '/^Add to /' } },
          { tap: { role: 'button', name: 'Eat out' } },
          { visible: { role: 'dialog', name: '/^Add to /' } },
          { visible: { role: 'textbox', name: 'Restaurant' } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: '/^Add to /' } },
        ],
      },
      {
        name: 'a note dinner can be edited',
        about: 'a free-text dinner has no recipe: the card offers Edit note, which opens the note in the add-meal sheet',
        state: 'no-dinner',
        ops: [
          { api: { method: 'PUT', path: '/api/meals/{today}/dinner', body: { free_text: 'Pizza night {tag}' }, status: 201 }, undo: [{ api: { method: 'DELETE', path: '/api/meals/{today}/dinner' } }] },
          { goto: '/' },
          { visible: { role: 'region', name: 'Tonight', has: { text: 'Pizza night {tag}' } } },
          { tap: { role: 'button', name: 'Edit note' } },
          { visible: { role: 'dialog', name: 'Edit note' } },
          { value: { target: { role: 'textbox', name: 'Note' }, equals: 'Pizza night {tag}' } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: 'Edit note' } },
        ],
      },
    ],
  },
  {
    id: 'today.tonight.plan',
    title: 'Plan dinner from Today',
    description: 'With no dinner planned, Plan dinner (also Leftovers and Eat out) opens the add-meal sheet for tonight; adding a dish makes the card show it.',
    routes: [],
    owns: TODAY_SRC,
    reach: [{ goto: '/' }, { tap: { role: 'button', name: 'Plan dinner' } }],
    states: { default: { about: 'no dinner planned', scenario: 'no-dinner' } },
    checks: [{ visible: { role: 'dialog', name: '/^Add to /' } }],
    flows: [
      {
        name: 'plan a note dinner',
        about: 'Plan dinner > Note > save: the Tonight card now shows the typed dinner (removed again afterwards)',
        state: 'default',
        ops: [
          { goto: '/' },
          { tap: { role: 'button', name: 'Plan dinner' } },
          { visible: { role: 'dialog', name: '/^Add to /' } },
          { tap: { role: 'button', name: '/^Note/' } },
          { fill: { role: 'textbox', name: 'Note', value: 'Soup night {tag}' } },
          { tap: { role: 'button', name: '/^(Add|Save)/', in: { role: 'dialog', name: '/^Add to /' } }, undo: [{ api: { method: 'DELETE', path: '/api/meals/{today}/dinner' } }] },
          { notVisible: { role: 'dialog', name: '/^Add to /' } },
          { visible: { role: 'region', name: 'Tonight', has: { text: 'Soup night {tag}' } } },
        ],
      },
    ],
  },
  {
    id: 'today.later',
    title: 'Later today',
    description: 'The rest of the day as a timeline with a now line, prep tasks and weather per row; all-day events as chips; a Tomorrow strip; after the evening it becomes Tomorrow.',
    routes: [],
    owns: TODAY_SRC,
    reach: [{ goto: '/' }],
    states: {
      default: { about: 'events after 3:20 PM', checks: [{ visible: { role: 'region', name: 'Later today' } }] },
      'free-day': {
        about: 'nothing planned: the timeline says so and has no times',
        scenario: 'empty-day',
        checks: [{ visible: { role: 'region', name: 'Later today', has: { text: 'Nothing planned' } } }, { count: { css: '[aria-label="Later today"] time', n: 0 } }],
      },
      tomorrow: {
        about: 'after the evening the timeline is tomorrow\'s',
        clock: at('21:15'),
        checks: [{ visible: { role: 'region', name: 'Tomorrow' } }, { count: { role: 'region', name: 'Later today', n: 0 } }, { count: { css: '[aria-label="Tomorrow"] time', min: 1 } }],
      },
    },
    checks: [],
    flows: [
      {
        name: 'timeline order',
        about: 'events after now are in time order with the now line before the first; earlier ones count as done; all-day events are chips; tomorrow\'s first events are pills',
        ops: [
          { goto: '/' },
          { wait: { role: 'region', name: 'Later today' } },
          { order: { target: { css: '[aria-label="Later today"] time', }, filter: '^\\d', equals: ['4:30 PM\n1.5 hr', '5:00 PM\n30 min', '6:30 PM\n1 hr', '8:00 PM\n30 min'] } },
          { text: '2 done' },
          { text: 'Garbage + recycling' },
          { text: 'Pajama Day at school' },
          { text: 'Morgan in Montréal' },
          { text: '+5 more' },
        ],
      },
    ],
  },
  {
    id: 'today.todos',
    title: 'To-dos on Today',
    description:
      'Dated to-dos from the lists show in Later today as a "To-dos" group: overdue ones first with their red date ("Overdue · Sat, Oct 10"), then those due today. The check ticks one off at once; its title opens the Task sheet. The Now card also gets a line ("1 to-do due today, 1 overdue"). Nothing shows when none is due.',
    routes: [],
    owns: [...TODAY_SRC, 'packages/core/web/src/screens/lists/**'],
    reach: [{ goto: '/' }],
    states: {
      default: {
        about: 'Mon Oct 12: tires (Sat Oct 10, overdue) and rake the yard (today)',
        checks: [
          { visible: { role: 'group', name: 'To-dos' } },
          { visible: { text: 'Overdue · Sat, Oct 10' } },
          { visible: { role: 'button', name: '/Swap summer and winter tires/' } },
          { visible: { role: 'button', name: '/Rake the front yard/' } },
        ],
      },
      quiet: {
        about: 'a free day, so the Now card is quiet enough to carry the to-do line',
        scenario: 'empty-day',
        checks: [{ visible: { role: 'region', name: 'Now', has: { text: '/\\d+ to-dos? due today, \\d+ overdue/' } } }],
      },
    },
    checks: [{ visible: { role: 'region', name: 'Later today' } }],
    flows: [
      {
        name: 'ticking a to-do on Today completes it on its list',
        ops: [
          {
            api: { method: 'POST', path: '/api/lists/weekend/items', body: { title: 'Call plumber {tag}', due: '{today}' }, as: 'task' },
            undo: [{ api: { method: 'DELETE', path: '/api/lists/weekend/items/{task.id}' } }],
          },
          { goto: '/' },
          { visible: { role: 'checkbox', name: 'Done: Call plumber {tag}', exact: true } },
          { tap: { role: 'checkbox', name: 'Done: Call plumber {tag}', exact: true } },
          { count: { role: 'checkbox', name: 'Done: Call plumber {tag}', exact: true, n: 0 } },
          { goto: '/lists/weekend' },
          // ticked rows fold behind the Done toggle (collapsed per visit)
          { tap: { role: 'button', name: '/^Done · \\d+$/' } },
          { checked: { role: 'checkbox', name: 'Call plumber {tag}', exact: true } },
        ],
      },
      {
        name: 'a to-do\'s title opens its task',
        ops: [
          {
            api: { method: 'POST', path: '/api/lists/weekend/items', body: { title: 'Book the sitter {tag}', due: '{today}' }, as: 'task' },
            undo: [{ api: { method: 'DELETE', path: '/api/lists/weekend/items/{task.id}' } }],
          },
          { goto: '/' },
          { tap: { role: 'button', name: '/Book the sitter {tag}/', in: { role: 'group', name: 'To-dos' } } },
          { visible: { role: 'dialog', name: 'Task', exact: true } },
          { visible: { role: 'button', name: 'Book the sitter {tag}', exact: true, in: { role: 'dialog', name: 'Task', exact: true } } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: 'Task', exact: true } },
        ],
      },
      {
        name: 'the Now card says how many to-dos are due',
        about: 'A one-line summary that links to the lists; it is a low-priority line, so it shows when nothing more pressing fills the card.',
        state: 'quiet',
        ops: [{ goto: '/' }, { visible: { role: 'region', name: 'Now', has: { text: '/\\d+ to-dos? due today, \\d+ overdue/' } } }, { tap: { role: 'link', name: '/to-dos? due today/', in: { role: 'region', name: 'Now' } } }, { url: '/lists' }],
      },
    ],
  },
  {
    id: 'today.birthdays',
    title: 'Birthdays',
    description: 'A birthday on the day or the day before is a celebratory banner above Now ("Birthday today" / "Birthday tomorrow", one line per person with their age). Two to seven days out is a quiet line at the top of Later ("Morgan turns 43 · Tue, Oct 20"). The birthday is not repeated as an all-day chip. Nothing shows when no one has a birthday in those days.',
    routes: [],
    owns: TODAY_SRC,
    reach: [{ goto: '/' }],
    states: {
      // the seeded day: the nearest birthday (Morgan, Oct 20) is eight days off, so neither the banner nor the line shows
      default: { about: 'Mon Oct 12: no birthday in the next seven days', checks: [{ count: { role: 'region', name: 'Birthday today', n: 0 } }, { count: { text: 'turns', in: { role: 'region', name: 'Later today' }, n: 0 } }] },
      'birthday-today': {
        about: 'Tue Oct 20 at 9 AM: Morgan turns 43 and Nora turns 7',
        clock: '2026-10-20T09:00:00-04:00',
        checks: [{ visible: { role: 'region', name: 'Birthday today' } }, { text: 'Morgan is 43 today' }, { text: 'Nora is 7 today' }],
      },
      'birthday-eve': {
        about: 'Mon Oct 19 at 9 AM: Morgan and Nora turn 43 and 7 tomorrow, so the banner says so',
        clock: '2026-10-19T09:00:00-04:00',
        checks: [{ visible: { role: 'region', name: 'Birthday tomorrow' } }, { text: 'Morgan turns 43' }, { text: 'Nora turns 7' }, { count: { role: 'region', name: 'Birthday today', n: 0 } }],
      },
      'birthday-soon': {
        about: 'Tue Oct 13 at 9 AM: Morgan turns 43 in seven days, so it is a line in Later and no banner',
        clock: '2026-10-13T09:00:00-04:00',
        checks: [{ visible: { role: 'region', name: 'Later today', has: { text: 'Morgan turns 43 · Tue, Oct 20' } } }, { count: { role: 'region', name: 'Birthday today', n: 0 } }],
      },
    },
    checks: [],
    flows: [
      {
        name: 'the banner sits above Now and the day\'s birthday is not repeated as a chip in Later',
        state: 'birthday-today',
        ops: [
          { goto: '/' },
          { visible: { role: 'region', name: 'Birthday today' } },
          { count: { role: 'region', name: 'Birthday today', n: 1 } },
          { count: { text: 'birthday', in: { role: 'region', name: 'Later today' }, n: 0 } },
        ],
      },
      {
        name: 'a birthday in the next seven days is a quiet line in Later',
        state: 'birthday-soon',
        ops: [{ goto: '/' }, { visible: { text: 'Morgan turns 43 · Tue, Oct 20', in: { role: 'region', name: 'Later today' } } }],
      },
    ],
  },
];
