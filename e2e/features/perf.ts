import type { Feature, Flow, Op, Target } from 'featuremap';
import { familyTodo, openTask, taskPane, taskSheet } from './lists.ts';

/**
 * Quality flows: the journeys (J1-J6) and resilience checks (slow network, offline, two devices, deploy mid-session) of the quality
 * harness, as flows of the features they exercise. They carry `perf` annotations that e2e/quality/lib/perf.ts times and records (budgets are
 * named in e2e/quality/budgets.ts); the functional suite skips them. Each is attached to the feature that owns the sheet or route it is
 * about (see attachPerf), so `npm run quality -- --feature lists` runs the list journeys.
 */
const phone = ['phone'];
const wide = ['tablet'];

const mainNav = (name: string): Target => ({ role: 'link', name, exact: true, in: { role: 'navigation', name: 'Main' } });
const TABS = ['Today', 'Calendar', 'Meals', 'Lists'];
/** Opens a section from the tab bar / rail; sections outside the phone tab bar go through Menu. `perf` goes on the op that makes it happen. */
const goTab = (name: string, perf?: Op['perf']): Op[] =>
  TABS.includes(name)
    ? name === 'Today'
      ? [
          { tap: mainNav('Mantle home'), layouts: wide, perf },
          { tap: mainNav(name), layouts: phone, perf },
        ]
      : [{ tap: mainNav(name), perf }]
    : [
        { tap: mainNav(name), layouts: wide, perf },
        { group: [{ tap: { role: 'link', name: 'Menu', exact: true } }, { tap: { role: 'link', name, exact: true } }], layouts: phone, perf },
      ];
/** the Groceries list is open: wide has its heading, the phone its chip (in the Lists chip row) marked as the current page */
const groceriesLink: Target = { role: 'link', name: '/^Groceries/', in: { role: 'navigation', name: 'Lists', exact: true } };
const onGroceries = (extra: { timeout?: number; perf?: Op['perf'] } = {}): Op[] => [
  { visible: { role: 'heading', name: '/^Groceries/' }, layouts: wide, ...extra },
  { attr: { target: groceriesLink, name: 'aria-current', equals: 'page' }, layouts: phone, ...(extra.timeout ? { timeout: extra.timeout } : {}), ...(extra.perf ? { perf: extra.perf } : {}) },
];
const addMenu = (tile: string): Op[] => [{ tap: { role: 'button', name: 'Add', exact: true } }, { tap: { role: 'button', name: tile } }];

/** The field that adds items to an open list: the + sheet's "Item" on a phone, the list's own field on wide screens. */
const itemField = (list: string): Target[] => [{ role: 'textbox', name: 'Item', in: { role: 'dialog', name: `Add to ${list}` } }, { label: `Add an item to ${list}`, exact: true }];
const openAdder = (): Op[] => [...addMenu('/^List item/').map((o) => ({ ...o, layouts: phone }) as Op)];
const field = (list: string) => ({ phone: itemField(list)[0]!, wide: itemField(list)[1]! });
const withField = (list: string, build: (t: Target) => Op): Op[] => [
  { ...build(field(list).phone), layouts: phone } as Op,
  { ...build(field(list).wide), layouts: wide } as Op,
];
const doneAdding: Op = { tap: { role: 'button', name: 'Done', in: { role: 'dialog', name: '/^Add to /' } }, layouts: phone };
const delay = 800;
const slow = (): Op => ({ network: { match: '/\\/api\\//', delay } });
const grocery = (p: string) => `/api/lists/groceries${p}`;
const deleteItems = (prefix: string): Op => ({ do: { name: 'quality.deleteListItems', args: { list: 'groceries', prefix } } });

// ------------------------------------------------------------------------------------------------------------------------ J1
const J1: Flow = {
  name: 'check Today: cold start, warm start, around the app',
  perf: { journey: 'J1 Check Today' },
  ops: [
    { goto: '/', perf: { kind: 'usable', step: 'cold start', metric: 'navigation → Today usable', budget: 'coldStartMs', cold: true, paints: true } },
    { sleep: 1500, perf: { kind: 'window-end', step: 'cold load' } },
    { visible: { role: 'heading', name: '/^(Later today|Tomorrow)$/', level: 2 } },
    { sleep: 500 },
    { reload: true, perf: { kind: 'usable', step: 'warm start', metric: 'reload → Today usable', budget: 'warmStartMs' } },
    { sleep: 1000 },
    { sleep: 0, perf: { kind: 'window-begin' } },
    ...goTab('Calendar', { kind: 'settle', step: 'Today → Calendar', expect: 'main h2, main [role=region], main section', budget: 'settleMs', note: 'route chunk + data' }),
    ...goTab('Today', { kind: 'settle', step: 'Calendar → Today (warm route)', expect: 'main h2, main section', budget: 'settleMs' }),
    { scroll: { to: 600 } },
    { sleep: 250 },
    { scroll: { to: 'top' }, perf: { kind: 'window-end', step: 'navigate + scroll' } },
    { visible: { role: 'heading', name: '/^(Later today|Tomorrow)$/', level: 2 } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J2
const J2: Flow = {
  name: 'add, tick and clear a list item (optimistic)',
  perf: { journey: 'J2 List item', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { sleep: 0, perf: { kind: 'window-begin' } },
    ...goTab('Lists', { kind: 'settle', step: 'Today → Lists', expect: 'main li[data-item]', budget: 'settleMs', note: 'route chunk + list data' }),
    ...onGroceries(),
    ...openAdder(),
    ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Quality oats {tag}' }, undo: [deleteItems('Quality oats {tag}')] })),
    ...withField('Groceries', (t) => ({ press: { key: 'Enter', on: t }, perf: { kind: 'tap', step: 'add item (Enter)', until: { text: 'Quality oats {tag}' }, note: 'optimistic' } })),
    doneAdding,
    { visible: { role: 'checkbox', name: 'Quality oats {tag}', exact: true } },
    { sleep: 600 },
    // a ticked shopping item moves to the folded "In the cart" section, so its checkbox leaves the page: the row leaving the list is the answer
    { tap: { role: 'checkbox', name: 'Quality oats {tag}', exact: true }, perf: { kind: 'tap', step: 'tick item', until: { notText: 'Quality oats {tag}' }, note: 'optimistic: the row moves to In the cart' } },
    { sleep: 600 },
    { tap: { role: 'button', name: '/^Clear (\\d+ )?checked$/' }, perf: { kind: 'tap', step: 'clear checked', until: { notText: 'Quality oats {tag}' }, note: 'optimistic' } },
    { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J3
const slot = (d: string): Target => ({ css: `[data-mslot="${d}|dinner"]` });
const J3: Flow = {
  name: 'plan a meal and move it',
  perf: { journey: 'J3 Meal plan', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { sleep: 0, perf: { kind: 'window-begin' } },
    { sleep: 0, undo: [{ api: { method: 'DELETE', path: '/api/meals/2026-10-19/dinner?position=0' } }, { api: { method: 'DELETE', path: '/api/meals/2026-10-20/dinner?position=0' } }] },
    ...goTab('Meals', { kind: 'settle', step: 'Today → Meals', expect: 'main button', budget: 'settleMs', note: 'route chunk + week data' }),
    { goto: '/meals?week=2026-10-19' },
    { visible: { role: 'button', name: '/Add dinner$/', in: { css: '[data-week="2026-10-19"]' } } },
    { sleep: 0, perf: { kind: 'window-begin' } },
    { tap: { role: 'button', name: '/Add dinner$/', in: { css: '[data-week="2026-10-19"]' } }, perf: { kind: 'settle', step: 'open add menu', expect: '[role=group][aria-label="Meal"]', budget: 'sheetSettleMs', tolerance: 0, note: 'menu / sheet chunk' } },
    { tap: { role: 'button', name: '/^Recipe/' } },
    { fill: { role: 'searchbox', name: 'Search recipes', value: 'Greek' } },
    { tap: { role: 'button', name: '/Greek chicken bowls/' }, perf: { kind: 'tap', step: 'pick recipe', until: { path: '/meals', text: 'Greek chicken bowls' }, note: 'back on Meals, slot filled' } },
    { visible: { role: 'link', name: '/Greek chicken bowls/' } },
    { sleep: 0, perf: { kind: 'mark', name: 'drop' } },
    { drag: { from: { role: 'link', name: '/Greek chicken bowls/', in: slot('2026-10-19') }, to: slot('2026-10-20') } },
    { wait: { css: '[data-mslot="2026-10-20|dinner"] a' }, perf: { kind: 'elapsed', since: 'drop', step: 'drop on Tuesday', metric: 'drop → dish in its new slot', note: 'optimistic; a drag fires no click, so not tap-measured' } },
    { visible: { role: 'link', name: '/Greek chicken bowls/', in: slot('2026-10-20') } },
    { tap: { role: 'link', name: '/Greek chicken bowls/', in: slot('2026-10-20') } },
    { tap: { role: 'button', name: '/^Remove(?! from favourites)/' }, perf: { kind: 'tap', step: 'remove meal', until: { anyOf: [{ notText: 'Greek chicken bowls' }, { text: 'Removed' }] }, note: 'optimistic' } },
    { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J4
const J4: Flow = {
  name: 'import a recipe from a link',
  perf: { journey: 'J4 Import recipe', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { sleep: 0, undo: [{ do: { name: 'quality.deleteRecipes', args: { prefix: 'Quality chili {tag}' } } }] },
    ...goTab('Recipes', { kind: 'settle', step: 'Today → Recipes', expect: 'main [role=searchbox], main input[type=search]', budget: 'settleMs', note: 'route chunk + 100s of rows' }),
    { sleep: 0, perf: { kind: 'window-begin' } },
    { group: addMenu('/^Recipe/'), layouts: phone, perf: { kind: 'settle', step: 'open Add a recipe', expect: 'dialog[open] textarea', budget: 'menuThenSheetSettleMs', tolerance: 0, note: 'includes the + menu on phones' } },
    { tap: { role: 'button', name: 'Add recipe', exact: true, in: { role: 'main' } }, layouts: wide, perf: { kind: 'settle', step: 'open Add a recipe', expect: 'dialog[open] textarea', budget: 'sheetSettleMs', tolerance: 0 } },
    { fill: { role: 'textbox', name: 'Recipe link or text', exact: true, value: 'https://www.example-recipes.test/chili', in: { role: 'dialog', name: 'Add a recipe', exact: true } } },
    { tap: { role: 'button', name: 'Import', exact: true, in: { role: 'dialog', name: 'Add a recipe', exact: true } }, perf: { kind: 'tap', step: 'Import tap', until: { anyOf: [{ exists: '[role=alertdialog]' }, { pathStarts: '/drafts/' }] }, note: 'import overlay shown' } },
    { sleep: 0, perf: { kind: 'mark', name: 'import' } },
    { url: '/drafts/*', perf: { kind: 'elapsed', since: 'import', step: 'import', metric: 'link → review screen (mock importer)', note: 'includes server work' } },
    { visible: { css: '[aria-label="Ingredient check"]' } },
    { sleep: 500 },
    { fill: { label: 'Title', exact: true, value: 'Quality chili {tag}' } },
    { visible: { role: 'status', hasText: 'All changes saved' } },
    { tap: { role: 'button', name: 'Save recipe', visible: true }, perf: { kind: 'settle', step: 'Save recipe → recipe page', expect: 'main h1, main h2', budget: 1200, tolerance: 0, note: 'server save + route; budget relaxed to 1200' } },
    { url: '/recipes/*' },
    { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J5
const newEvent: Target = { role: 'dialog', name: 'New event', exact: true };
const J5: Flow = {
  name: 'add a calendar event',
  perf: { journey: 'J5 Add event', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { sleep: 0, perf: { kind: 'window-begin' } },
    { tap: { role: 'button', name: 'Add', exact: true }, perf: { kind: 'settle', step: 'open + menu', expect: 'dialog[open]', budget: 'sheetSettleMs', tolerance: 0, note: 'menu sheet' } },
    { tap: { role: 'button', name: '/^Event/' }, perf: { kind: 'settle', step: 'open New event', expect: 'dialog[open] input', budget: 'sheetSettleMs', tolerance: 0, note: 'sheet chunk' } },
    { fill: { label: 'Title', exact: true, value: 'Quality dentist {tag}', in: newEvent }, undo: [{ do: { name: 'quality.deleteEvents', args: { title: 'Quality dentist {tag}' } } }] },
    { fill: { label: 'Start time', exact: true, value: '16:00', in: newEvent } },
    { fill: { label: 'End time', exact: true, value: '17:00', in: newEvent } },
    { tap: { role: 'button', name: 'Save event', exact: true, in: newEvent }, perf: { kind: 'tap', step: 'Save event', until: { dialogClosed: true }, note: 'sheet closes' } },
    { visible: { text: 'Quality dentist {tag}', exact: true, in: { role: 'main' } } },
    ...goTab('Calendar', { kind: 'settle', step: 'Today → Calendar week', expect: 'main section, main [role=region], main h2', budget: 'settleMs', note: 'route chunk + week data' }),
    { visible: { role: 'button', name: '/4:00 PM Quality dentist {tag}/' } },
    { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J6
const J6: Flow = {
  name: 'open a recipe, edit it, save',
  perf: { journey: 'J6 Edit recipe', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { api: { method: 'POST', path: '/api/recipes', body: { title: 'Quality dish {tag}', servings: 4, ingredients: [{ raw: '2 cups rice' }, { raw: '1 tsp salt' }, { raw: '3 cloves garlic' }], steps: ['Rinse the rice.', 'Cook it.', 'Season it.'] }, as: 'dish' }, undo: [{ api: { method: 'DELETE', path: '/api/recipes/{dish.id}' } }] },
    { sleep: 0, perf: { kind: 'window-begin' } },
    ...goTab('Recipes'),
    { fill: { role: 'searchbox', name: 'Search recipes', value: 'Quality dish {tag}' } },
    { visible: { role: 'link', name: '/Quality dish {tag}/' } },
    { tap: { role: 'link', name: '/Quality dish {tag}/' }, perf: { kind: 'settle', step: 'open recipe', expect: 'main h1, main h2', budget: 'settleMs', note: 'route chunk + recipe fetch' } },
    { visible: { role: 'heading', name: 'Quality dish {tag}' } },
    { tap: { role: 'link', name: '/^Edit/', visible: true }, perf: { kind: 'settle', step: 'open Edit (full sheet)', expect: 'dialog[open] input:not([type=file]), dialog[open] textarea', budget: 'recipeEditSettleMs', tolerance: 0, note: 'route-backed sheet over the recipe' } },
    { fill: { label: 'Title', exact: true, value: 'Quality dish {tag} edited' } },
    { tap: { role: 'button', name: '/^Save/', visible: true, nth: -1 }, perf: { kind: 'tap', step: 'Save edit', until: { allOf: [{ text: 'Quality dish {tag} edited' }, { dialogClosed: true }] }, note: 'sheet closes, new title shown' } },
    { visible: { role: 'heading', name: 'Quality dish {tag} edited' } },
    { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
  ],
};

// ---------------------------------------------------------------------------------------------------------------------- R1 slow network
const RJ = 'R1 Slow network (API +800 ms)';
const R1a: Flow = {
  name: 'slow network: optimistic writes stay instant, controls never freeze',
  perf: { journey: RJ, sw: 'block', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/lists/groceries' },
    ...onGroceries(),
    ...openAdder(),
    { sleep: 0, undo: [deleteItems('Quality slow {tag}')] },
    slow(),
    ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Quality slow {tag}' } })),
    { sleep: 0, perf: { kind: 'mark', name: 't0' } },
    ...withField('Groceries', (t) => ({ press: { key: 'Enter', on: t }, perf: { kind: 'tap', step: 'add list item', until: { text: 'Quality slow {tag}' }, note: 'optimistic while the POST is in flight' } })),
    // the field is usable again at once: a second item goes in while the first is still saving
    ...withField('Groceries', (t) => ({ enabled: t })),
    ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Quality slow {tag} two' } })),
    ...withField('Groceries', (t) => ({ press: { key: 'Enter', on: t } })),
    { visible: { role: 'checkbox', name: 'Quality slow {tag} two', exact: true }, perf: { kind: 'elapsed', since: 't0', step: 'add list item', metric: 'two quick adds both on screen', budget: 'slowNetworkDelayMs', plus: 'slowNetworkSlackMs', note: 'second add did not wait for the first' } },
    doneAdding,
    { sleep: delay * 3 },
    { network: { match: '/\\/api\\//', off: true } },
    { reload: true },
    { visible: { role: 'checkbox', name: 'Quality slow {tag}', exact: true } },
    { visible: { role: 'checkbox', name: 'Quality slow {tag} two', exact: true } },
  ],
};

const R1b: Flow = {
  name: 'slow network: Save event shows it is working',
  perf: { journey: RJ, sw: 'block', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    ...addMenu('/^Event/'),
    { fill: { label: 'Title', exact: true, value: 'Quality slow event {tag}', in: newEvent }, undo: [{ do: { name: 'quality.deleteEvents', args: { title: 'Quality slow event {tag}' } } }] },
    { fill: { label: 'Start time', exact: true, value: '16:00', in: newEvent } },
    { fill: { label: 'End time', exact: true, value: '17:00', in: newEvent } },
    slow(),
    { sleep: 0, perf: { kind: 'mark', name: 'save' } },
    { tap: { role: 'button', name: 'Save event', exact: true, in: newEvent }, perf: { kind: 'tap', step: 'Save event', until: { saving: true }, note: 'pending state visible' } },
    { do: { name: 'quality.assertSaveNotFrozen' }, perf: { kind: 'bool', step: 'Save event', metric: 'button not frozen (a disabled button needs a busy sign)', note: 'a disabled button with no spinner/label change reads as hung' } },
    { notVisible: newEvent, timeout: delay + 600 + 5000, perf: { kind: 'elapsed', since: 'save', step: 'Save event', metric: 'tap → sheet closed', budget: 'slowNetworkDelayMs', plus: 'slowNetworkSlackMs', note: 'one 800 ms round trip + slack' } },
  ],
};

const R1c: Flow = {
  name: 'slow network: a screen opened for the first time shows a skeleton, not a blank, and does not jump',
  perf: { journey: RJ, sw: 'block', profiles: ['phone', 'frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    slow(),
    { sleep: 0, perf: { kind: 'window-begin' } },
    ...goTab('Meals', { kind: 'tap', step: 'open Meals (first time)', until: { skeletonOrContent: true }, note: 'skeleton or content, never blank' }),
    { sleep: delay + 800, perf: { kind: 'window-end', step: 'open Meals (skeleton → content)' } },
    { visible: { css: '#main' } },
  ],
};
// every screen that stands a skeleton in for a list or grid: the skeleton must be the size of what replaces it (cold Chromium context, retries once)
const R1e = (tab: string): Flow => ({
  name: `slow network: ${tab} skeleton matches the content (no jump)`,
  perf: { journey: RJ, sw: 'block', samples: 1, profiles: ['phone-throttled', 'frame'], windowStep: `open ${tab} (skeleton → content)` },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    slow(),
    { sleep: 0, perf: { kind: 'window-begin' } },
    ...goTab(tab),
    { sleep: delay + 800 },
    { visible: { css: '#main' } },
  ],
});
const R1d: Flow = {
  name: 'slow network: cold start paints the app shell before the data arrives',
  perf: { journey: RJ, sw: 'block' },
  ops: [slow(), { goto: '/', perf: { kind: 'usable-info', step: 'cold start, API +800 ms', metric: 'first frame of the app (shell + skeleton)', budget: 'firstRenderSlowApiMs' } }, { visible: { css: '#main' } }],
};

// ------------------------------------------------------------------------------------------------------------------------ R2 offline
const OJ = 'R2 Offline';
const notSaved = (t: string): Target => ({ role: 'button', name: `/^${t} Not saved/` });
const R2a: Flow = {
  name: 'offline: an add says so and loses nothing',
  perf: { journey: OJ, sw: 'block', profiles: ['frame'] },
  ops: [
    { goto: '/lists/groceries' },
    ...onGroceries(),
    ...openAdder(),
    { sleep: 0, undo: [{ offline: false }, deleteItems('Quality offline {tag}')] },
    { offline: true },
    ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Quality offline {tag}' } })),
    { sleep: 0, perf: { kind: 'mark', name: 'enter' } },
    ...withField('Groceries', (t) => ({ press: { key: 'Enter', on: t } })),
    // a message, in time: a toast / banner / status that mentions the connection or the failure
    { anyOf: [{ visible: { role: 'status', hasText: '/offline|connection|couldn.t|try again|network/i' } }, { visible: { role: 'alert' } }], timeout: 8000, perf: { kind: 'bool', step: 'add item while offline', metric: 'a clear message appears' } },
    { sleep: 0, perf: { kind: 'elapsed', since: 'enter', step: 'add item while offline', metric: 'time to message' } },
    { sleep: 1500 },
    // no data loss: the text is still in the field, or the item is still on screen as pending/failed
    {
      anyOf: [
        ...itemField('Groceries').map((t) => ({ value: { target: t, equals: 'Quality offline {tag}' } })),
        { visible: { role: 'checkbox', name: 'Quality offline {tag}', exact: true } },
        { visible: notSaved('Quality offline {tag}') },
      ],
      perf: { kind: 'bool', step: 'add item while offline', metric: 'typed text not lost (in field or as a row)' },
    },
    { visible: notSaved('Quality offline {tag}'), perf: { kind: 'bool', step: 'add item while offline', metric: 'the row says it is not saved' } },
    doneAdding,
    // back online: one tap finishes the job (no retyping)
    { offline: false },
    { tap: notSaved('Quality offline {tag}'), perf: { kind: 'try' } },
    { api: { path: grocery(''), pick: 'items', where: { title: 'Quality offline {tag}' }, min: 1 } },
  ],
};

const R2b: Flow = {
  name: 'offline: opening the app with no connection',
  perf: { journey: OJ, sw: 'allow', profiles: ['frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    // service worker installed and the shell kept (a person who goes offline later than this is in the same state)
    { do: { name: 'quality.assertShellCached' }, timeout: 20000 },
    { offline: true, undo: [{ offline: false }] },
    { reload: true, perf: { kind: 'try' } },
    { sleep: 1500 },
    { group: [{ count: { css: '#app header, #app nav, #app main', min: 1 } }, { notText: '/couldn.t load this screen/i' }], perf: { kind: 'bool', step: 'reload with no connection', metric: 'app opens (not the browser error page)', hard: 'chromium', noteFail: "an installed PWA would show the browser's error page" } },
    { visible: { role: 'status', hasText: '/offline/i' }, perf: { kind: 'bool', step: 'reload with no connection', metric: 'app says it is offline', hard: 'chromium', note: 'WebKit: service worker offline launch is only judged on a device' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ R3 deploy
const DJ = 'R3 Deploy mid-session';
const R3: Flow = {
  name: 'deploy mid-session: a lazy chunk that no longer exists',
  perf: { journey: DJ, sw: 'block', profiles: ['frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    // the old tab asks for the Lists screen chunk; the new deploy renamed it: 404 until the page navigates (a reload picks up the new build)
    { network: { match: '/\\/assets\\/Lists-[^/]+\\.js$/', fulfill: { status: 404 }, untilNavigation: true } },
    ...goTab('Lists'),
    ...onGroceries({ timeout: 5000, perf: { kind: 'bool', step: 'screen chunk 404', metric: 'recovers without a tap', hard: 'chromium', noteFail: 'not auto-recovered (WebKit keeps the failed module fetch across a same-URL retry)' } }),
    { anyOf: [{ visible: { role: 'heading', name: '/^Groceries/' } }, { visible: groceriesLink }, { visible: { role: 'button', name: 'Reload', exact: true } }], perf: { kind: 'bool', step: 'screen chunk 404', metric: 'a clear way out (Reload button)' } },
    { tap: { role: 'button', name: 'Reload', exact: true }, timeout: 1500, perf: { kind: 'try' } },
    ...onGroceries({ timeout: 8000, perf: { kind: 'bool', step: 'screen chunk 404', metric: 'one tap on Reload brings the screen back', hard: 'chromium', note: 'info only on WebKit: Playwright WebKit keeps the failed module fetch across a same-URL reload' } }),
  ],
};
const R3c: Flow = {
  name: 'deploy mid-session: a sheet chunk that no longer exists',
  perf: { journey: DJ, sw: 'block', profiles: ['frame'] },
  ops: [
    { network: { match: '/\\/assets\\/AddEventSheet-[^/]+\\.js$/', fulfill: { status: 404 } } },
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { do: { name: 'quality.markAlive' } },
    ...addMenu('/^Event/'),
    { sleep: 2500 },
    { count: { role: 'progressbar', n: 0 }, perf: { kind: 'bool', step: 'sheet chunk 404', metric: 'no stuck progress bar' } },
    // either a message, or the app reloaded itself once onto the new build (vite:preloadError), which recovers without a tap
    { anyOf: [{ visible: { text: '/couldn.t open that/i' } }, { do: { name: 'quality.assertReloaded' } }], perf: { kind: 'bool', step: 'sheet chunk 404', metric: 'a message says what happened (or the app reloaded onto the new build)' } },
  ],
};
const R3b: Flow = {
  name: 'deploy mid-session: the server answers a missing asset with the app shell (200 text/html)',
  perf: { journey: DJ, sw: 'block', profiles: ['frame'] },
  ops: [
    { goto: '/' },
    { visible: { role: 'heading', name: 'Today' } },
    { network: { match: '/\\/assets\\/Meals-[^/]+\\.js$/', fulfill: { status: 200, contentType: 'text/html', body: '<!doctype html><html><body>app</body></html>' }, untilNavigation: true } },
    ...goTab('Meals'),
    { visible: { text: '/Shop for the week|Add dinner|dinner/i', in: { role: 'main' } }, timeout: 5000, perf: { kind: 'bool', step: 'screen chunk answered with HTML', metric: 'recovers without a tap', hard: 'chromium', note: 'WebKit limitation: Playwright WebKit keeps the failed module fetch across a same-URL retry' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ R4 two devices
const TJ = 'R4 Two devices';
const box = (t: string): Target => ({ role: 'checkbox', name: t, exact: true });
const R4: Flow = {
  name: 'two devices: edits show up elsewhere, conflicts do not crash',
  perf: { journey: TJ, sw: 'allow', profiles: ['frame'] },
  ops: [
    { open: { as: 'b' } },
    { goto: '/lists/groceries' },
    { on: { page: 'b', ops: [{ goto: '/lists/groceries' }] } },
    ...onGroceries(),
    { sleep: 0, undo: [deleteItems('Alpha {tag}'), deleteItems('Bravo {tag}'), deleteItems('Charlie {tag}')] },
    // A adds; B comes back to the app (the iOS "resume" case) and must see it
    ...openAdder(),
    ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Alpha {tag}' } })),
    ...withField('Groceries', (t) => ({ press: { key: 'Enter', on: t } })),
    doneAdding,
    { visible: box('Alpha {tag}') },
    { sleep: 400 },
    { sleep: 0, perf: { kind: 'mark', name: 'resume' } },
    { on: { page: 'b', ops: [{ event: { on: 'document', type: 'visibilitychange' } }] } },
    { on: { page: 'b', ops: [{ visible: box('Alpha {tag}'), timeout: 5000, perf: { kind: 'elapsed', since: 'resume', step: 'A adds, B resumes', metric: 'B shows the new item', budget: 'refreshVisibleMs' } }] } },
    // and by reload
    { on: { page: 'b', ops: [{ reload: true }, { visible: box('Alpha {tag}') }] } },
    // conflict 1: A deletes the item (another device) while B still shows it and ticks it
    { do: { name: 'quality.deleteListItems', args: { list: 'groceries', prefix: 'Alpha {tag}' } } },
    { on: { page: 'b', ops: [{ tap: box('Alpha {tag}') }, { sleep: 2500 }] } },
    { pageErrors: { page: 'b' }, perf: { kind: 'bool', step: 'B ticks an item A already deleted', metric: 'no crash, app still usable' } },
    { on: { page: 'b', ops: [{ count: { css: '#main', min: 1 } }, { reload: true }, { count: { ...box('Alpha {tag}'), n: 0 }, perf: { kind: 'bool', step: 'B ticks an item A already deleted', metric: 'after refresh B matches the server' } }] } },
    // conflict 2: both add at once; both items must survive on both devices after a refresh
    ...openAdder(),
    ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Bravo {tag}' } })),
    { on: { page: 'b', ops: [...openAdder(), ...withField('Groceries', (t) => ({ fill: { ...t, value: 'Charlie {tag}' } }))] } },
    ...withField('Groceries', (t) => ({ press: { key: 'Enter', on: t } })),
    { on: { page: 'b', ops: withField('Groceries', (t) => ({ press: { key: 'Enter', on: t } })) } },
    { sleep: 1200 },
    { reload: true },
    { on: { page: 'b', ops: [{ reload: true }] } },
    { count: { ...box('Bravo {tag}'), n: 1 }, perf: { kind: 'bool', step: 'both add at the same time', metric: 'A shows both items after refresh' } },
    { count: { ...box('Charlie {tag}'), n: 1 }, perf: { kind: 'bool', step: 'both add at the same time', metric: 'A shows both items after refresh (second)' } },
    { on: { page: 'b', ops: [{ count: { ...box('Bravo {tag}'), n: 1 }, perf: { kind: 'bool', step: 'both add at the same time', metric: 'B shows both items after refresh' } }, { count: { ...box('Charlie {tag}'), n: 1 }, perf: { kind: 'bool', step: 'both add at the same time', metric: 'B shows both items after refresh (second)' } }] } },
    // conflict 3: last write wins; A ticks Bravo, then B ticks it too: both converge after a refresh
    { tap: box('Bravo {tag}') },
    { sleep: 800 },
    { on: { page: 'b', ops: [{ tap: box('Bravo {tag}') }, { sleep: 800 }] } },
    { reload: true },
    { on: { page: 'b', ops: [{ reload: true }] } },
    // a ticked shopping item moves into the folded "In the cart" section, so its checkbox is gone: compare the cart heading instead
    { read: { as: 'stateA', target: { role: 'button', name: '/^In the cart/' } } },
    { on: { page: 'b', ops: [{ read: { as: 'stateB', target: { role: 'button', name: '/^In the cart/' } } }] } },
    { compare: { a: '{stateA}', op: '==', b: '{stateB}' }, perf: { kind: 'bool', step: 'both tick the same item', metric: 'A and B agree after refresh' } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J7
const J7: Flow = {
  name: 'indent a task by drag',
  about: 'Stamps is lifted over Wrapping paper and let go with a slide to the right: it becomes a subtask and the parent shows "0 of 1" in the next frame.',
  perf: { journey: 'J7 Indent by drag', profiles: ['phone', 'frame'] },
  ops: [
    ...familyTodo('Quality indent {tag}', false),
    { sleep: 0, perf: { kind: 'window-begin' } },
    { do: { name: 'lists.slideTo', args: { item: 'Stamps', over: 'Wrapping paper', dx: 70, hold: true } } },
    { do: { name: 'lists.release' }, perf: { kind: 'tap', step: 'drop to indent', until: { text: '0 of 1' }, note: 'optimistic: the row is a subtask before the server answers' } },
    { sleep: 600 },
    { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
    { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'Stamps' }, count: 1 } },
  ],
};

// ------------------------------------------------------------------------------------------------------------------------ J8
const J8 = (T: Target, layouts: string[], where: string): Flow => {
  const add: Target = { label: 'Add a subtask to Mom', exact: true, in: T };
  return {
    name: `add a subtask from the task (${where})`,
    layouts,
    perf: { journey: 'J8 Add a subtask', profiles: ['phone', 'frame'] },
    ops: [
      ...familyTodo('Quality subtask {tag}', false),
      ...openTask('Mom', T),
      { visible: { text: '0 of 3', in: T } },
      { sleep: 0, perf: { kind: 'window-begin' } },
      { fill: { ...add, value: 'Candles' } },
      { press: { key: 'Enter', on: add }, perf: { kind: 'tap', step: 'add subtask (Enter)', until: { text: '0 of 4' }, note: 'optimistic' } },
      { visible: { role: 'checkbox', name: 'Candles', exact: true, in: T } },
      { fill: { ...add, value: 'Mistletoe' } },
      { press: { key: 'Enter', on: add }, perf: { kind: 'tap', step: 'add a second subtask', until: { text: '0 of 5' }, note: 'the field stays focused' } },
      { sleep: 600 },
      { sleep: 0, perf: { kind: 'window-end', step: 'whole journey' } },
      { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'Mistletoe' }, count: 1 } },
    ],
  };
};

// ---------------------------------------------------------------------------------------------------------------------------- attach
type Owner = { sheet: string } | { route: string } | { feature: string };
const PERF: Array<{ owner: Owner; flows: Flow[] }> = [
  { owner: { route: '/' }, flows: [J1, R1d, R2b] },
  { owner: { sheet: 'add-list-item' }, flows: [J2, R1a, R2a, R4] },
  { owner: { sheet: 'add-meal' }, flows: [J3] },
  { owner: { sheet: 'add-recipe' }, flows: [J4] },
  { owner: { sheet: 'add-event' }, flows: [J5, R1b, R3c] },
  { owner: { sheet: 'recipe-edit' }, flows: [J6] },
  { owner: { route: '/meals' }, flows: [R1c, R3b] },
  { owner: { route: '/calendar/week' }, flows: [R1e('Calendar')] },
  { owner: { route: '/chores' }, flows: [R1e('Chores')] },
  { owner: { route: '/recipes' }, flows: [R1e('Recipes')] },
  { owner: { route: '/photos' }, flows: [R1e('Photos')] },
  { owner: { route: '/lists' }, flows: [R3] },
  { owner: { feature: 'lists.subtasks' }, flows: [J7, J8(taskSheet, phone, 'sheet'), J8(taskPane, wide, 'pane')] },
];

const orphans: string[] = [];
/** Adds the quality flows to the features that own the sheet or route they are about; one nobody owns is reported by perfProblems(). */
export function attachPerf(features: Feature[]): Feature[] {
  for (const { owner, flows } of PERF) {
    const f = features.find((x) => ('feature' in owner ? x.id === owner.feature : 'sheet' in owner ? x.sheets?.includes(owner.sheet) : x.routes.includes(owner.route)));
    const what = 'feature' in owner ? `feature ${owner.feature}` : 'sheet' in owner ? `sheet "${owner.sheet}"` : `route ${owner.route}`;
    if (!f) orphans.push(`the quality flows (${flows.map((x) => x.perf!.journey).join(', ')}) need a feature that owns ${what} (e2e/features/perf.ts)`);
    else f.flows = [...(f.flows ?? []), ...flows];
  }
  return features;
}
export const perfProblems = () => orphans;
