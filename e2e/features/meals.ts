import type { Check, Feature, Step, Target } from 'featuremap';

const SRC = ['packages/core/web/src/screens/meals/**', 'packages/core/worker/src/routes/meals.ts', 'packages/core/worker/src/meals/**', 'e2e/features/meals.ts', 'e2e/actions/meals.ts'];
const DRAG_SRC = [...SRC, 'packages/core/web/src/lib/press-drag.ts'];
const DETAIL_SRC = [...SRC, 'packages/core/web/src/screens/recipes/RecipeBody.tsx', 'packages/core/web/src/screens/recipes/view/**'];
const SHOP_SRC = [...SRC, 'packages/core/web/src/screens/recipes/groceries/**', 'packages/core/worker/src/routes/groceries.ts'];

const phone = ['phone'];
const wide = ['tablet'];

// ---- data helpers (plain strings and objects: the map stays data) ------------------------------------------------------------------
/** The plan week's nth day (per-device week, see featuremap.adapter vars) */
const day = (n: number) => (n ? `{planWeek+${n}d}` : '{planWeek}');
const shopDay = (n: number) => (n ? `{shopWeek+${n}d}` : '{shopWeek}');
const slot = (date: string, meal = 'dinner'): Target => ({ css: `[data-mslot="${date}|${meal}"]` });
const addDinnerIn = (date: string): Target => ({ role: 'button', name: '/Add…$/', in: slot(date) });
const clearDinner = (date: string): Step => ({ api: { method: 'DELETE', path: `/api/meals/${date}/dinner?position=0` } });
/** Registers "empty this dinner slot at the end" without changing anything now (a harmless read carries the undo). */
const guard = (date: string): Step => ({ api: { path: `/api/meals?from=${date}&to=${date}` }, undo: [clearDinner(date)] });
const plant = (date: string, body: unknown): Step => ({ api: { method: 'PUT', path: `/api/meals/${date}/dinner`, body }, undo: [clearDinner(date)] });
const status = (hasText: string): Target => ({ role: 'status', hasText });
const undoIn = (hasText: string): Step => ({ tap: { role: 'button', name: 'Undo', in: status(hasText) } });
const remove: Target = { role: 'button', name: '/^Remove$/' };
const addDialog: Target = { role: 'dialog', name: '/^Add to /' };
const noteBox: Target = { role: 'textbox', name: 'Note', exact: true };
const shopDialog: Target = { role: 'dialog', name: 'Shop for the week', exact: true };
const shopChip = (week: string): Target => ({ role: 'button', name: 'Shop for the week', exact: true, in: { css: `[data-week="${week}"]` } });
const liftedSlots = '[data-mslot][class*="target"], [data-mslot][class*="over"]';
const firstSlotLit = (): Check => ({ attr: { target: { css: '[data-mslot]' }, name: 'class', matches: 'target|over' } });
const noToast = (re: string): Check => ({ count: { role: 'status', hasText: re, n: 0 } });
/** the pill that follows the pointer while a dish is dragged */
const ghost: Target = { css: 'body > div[class*="ghost"]' };

export const meals: Feature[] = [
  // =============================================================================================================== the schedule
  {
    id: 'meals',
    title: 'Meal plan',
    description:
      'The plan as a schedule list of weeks (a dinner per day, smaller breakfast, lunch and Other rows when planned, a dashed Add… when empty, and a + under the date to add more once dinner is planned). Wide screens (tablet, frame) show the selected meal beside it; the phone shows the list and opens a meal as its own screen.',
    routes: ['/meals'],
    owns: SRC,
    reach: [{ goto: '/meals' }],
    states: {
      default: { about: 'the seeded weeks around Mon 2026-10-12' },
    },
    checks: [{ visible: { role: 'heading', name: '/Meals/' } }, { visible: { role: 'button', name: 'Shop for the week' } }],
    flows: [
      {
        name: 'weeks-and-days',
        about: 'weeks are labelled (Last / This / Next week), today is marked, planned dishes show with their small breakfast and lunch rows, a second dinner is a small row, past empty days stay quiet; every week that is not over has a Shop chip, last week (over) has none',
        ops: [
          { goto: '/meals' },
          { visible: { css: '[data-week="2026-10-05"] [data-wk]', hasText: 'Last week' } },
          { visible: { css: '[data-week="2026-10-12"] [data-wk]', hasText: 'This week' } },
          { visible: { css: '[data-week="2026-10-19"] [data-wk]', hasText: 'Next week' } },
          { attr: { target: { css: '[data-day="2026-10-12"]' }, name: 'aria-current', equals: 'date' } },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { visible: { text: 'Turkey wraps' } },
          { visible: { text: 'Oats', exact: false } },
          // the 13th has two dinners (Rigatoni, then Glazed chicken as a second, smaller row)
          { visible: { role: 'link', name: '/Rigatoni alla vodka/' } },
          { visible: { role: 'link', name: '/Glazed chicken/i' } },
          { visible: { text: 'Nothing planned', in: { css: '[data-week="2026-10-05"]' } } },
          // an empty day in the future offers Add…
          { visible: { role: 'button', name: '/Add…$/' } },
          { visible: shopChip('2026-10-12') },
          { visible: shopChip('2026-10-19') },
          { count: { ...shopChip('2026-10-05'), n: 0 } },
        ],
      },
      {
        name: 'several-recipes',
        about: 'a day with dinner planned has a + under its date: it adds further recipes to the dinner slot, or to another meal',
        ops: [
          { api: { method: 'PUT', path: '/api/meals/{planWeek+3d}/dinner', body: { recipe_id: 'rcp-fajitas', position: 0 } }, undo: [{ api: { method: 'DELETE', path: '/api/meals/{planWeek+3d}/dinner' } }] },
          { goto: '/meals?week={planWeek}' },
          { tap: { role: 'button', name: '/^Add more on /', in: { css: `[data-day="${day(3)}"]` } } },
          { tap: { role: 'button', name: '/^Recipe/' } },
          { fill: { role: 'searchbox', name: 'Search recipes', value: 'Greek' } },
          { tap: { role: 'button', name: '/Greek chicken bowls/' } },
          { visible: { role: 'link', name: '/Greek chicken bowls/', nth: 0 } },
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', count: 2 } },
        ],
      },
      {
        name: 'top-bar',
        about: 'Today (a button on wide screens, the calendar icon in the phone top bar) scrolls the list back to today after you opened a later week; Recipes opens Recipes (top bar on the phone, toolbar on wide screens)',
        ops: [
          { goto: '/meals?week=2026-10-19' },
          { inViewport: { css: '[data-week="2026-10-19"] [data-wk]' } },
          { measure: { as: 'before', what: 'top', target: { css: '[data-day="2026-10-12"]' } } },
          { tap: { role: 'button', name: 'Today', exact: true } },
          { measure: { as: 'after', what: 'top', target: { css: '[data-day="2026-10-12"]' }, until: { op: '>', value: '{before}' } } },
          { inViewport: { css: '[data-day="2026-10-12"]' } },
          { tap: { role: 'link', name: 'Recipes' } },
          { url: '/recipes' },
        ],
      },
      {
        name: 'asked-for-week',
        about: '?week= opens the list with that week at the top of the screen',
        ops: [{ goto: '/meals?week={planWeek}' }, { inViewport: { css: '[data-week="{planWeek}"] [data-wk]' } }, { visible: { css: '[data-week="{planWeek}"]' } }],
      },
      {
        name: 'more-weeks',
        about: 'scrolling to the end of the list adds more weeks',
        timeout: 90_000,
        ops: [
          { goto: '/meals' },
          { visible: { css: '[data-week="2026-10-12"]' } },
          { count: { css: '[data-week]', min: 3 } },
          { repeat: { values: [1, 2, 3], as: 'pass', ops: [{ scroll: { to: 'bottom' }, layouts: phone }, { scroll: { to: 'bottom', target: { css: '[aria-label="Meal plan"]' } }, layouts: wide }, { sleep: 700 }] } },
          { count: { css: '[data-week]', min: 7 } },
        ],
      },
      {
        name: 'week-load-error',
        about: 'when a week cannot be loaded its days say so and Try again fetches it',
        ops: [
          // the week answers 500 (not an aborted connection): the app stays online, so a later answer does not refresh every
          // week behind the test's back (which would take the Try again buttons away before the tap)
          // the failure below is a network op: on phone it runs without the service worker (shell.withoutServiceWorker says why)
          { do: { name: 'shell.withoutServiceWorker' } },
          { network: { match: '/\\/api\\/meals\\?/', fulfill: { status: 500 } } },
          { goto: '/meals' },
          { visible: { text: "Couldn't load these days" } },
          { network: { match: '/\\/api\\/meals\\?/', off: true } },
          { tap: { role: 'button', name: 'Try again', nth: 0 } },
          // the other failed week (this week) is the first Try again left
          { tap: { role: 'button', name: 'Try again', nth: 0 } },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
        ],
      },
      {
        name: 'wide-selects-tonight',
        about: 'wide: with no meal chosen the pane beside the list shows tonight\'s dinner',
        layouts: wide,
        ops: [{ goto: '/meals' }, { visible: { role: 'button', name: '/^Remove$/' } }, { visible: { role: 'heading', name: 'Sheet-pan chicken fajitas' } }, { visible: { role: 'link', name: 'Recipes' } }],
      },
      {
        name: 'wide-toolbar-add',
        about: 'wide: the toolbar Add button opens the add-meal popover for the selected day, and Escape closes it',
        layouts: wide,
        // the shell's own Add (the + menu in the main navigation) has the same name: this is the toolbar's, in the page
        ops: [{ goto: '/meals' }, { tap: { role: 'button', name: 'Add', exact: true, in: { role: 'main' } } }, { visible: addDialog }, { press: 'Escape' }, { notVisible: addDialog }],
      },
    ],
  },

  // ============================================================================================================== add-meal menu
  {
    id: 'meals.add-menu',
    title: 'Add a meal menu',
    description:
      'Add… opens the add-meal choices for that day: a meal switch (Breakfast, Lunch, Dinner by default, Other for things tied to no meal) and a recipe, a note, leftovers or eat out (restaurant name). A sheet on the phone, a popover beside the tapped item on wide screens.',
    routes: [],
    sheets: ['add-meal'],
    owns: SRC,
    reach: [{ goto: '/meals?week=2026-11-02' }, { tap: { role: 'button', name: '/Add…$/' } }],
    states: {
      default: { about: 'an empty future week', checks: [{ visible: { role: 'button', name: '/^Recipe/' } }, { visible: { role: 'button', name: '/^Note/' } }, { visible: { role: 'button', name: '/^Leftovers/' } }, { visible: { role: 'button', name: '/^Eat out/' } }, { visible: { role: 'group', name: 'Meal' } }] },
      // the two text steps are scanned on the phone (their text box is the phone input-size rule); the flows below run them
      eatout: { about: 'the Eat out step asks for a restaurant', layouts: phone, scan: true, functional: false, reach: [{ tap: { role: 'button', name: '/^Eat out/' } }], checks: [{ visible: { role: 'textbox', name: 'Restaurant' } }] },
      note: { about: 'the Note step', layouts: phone, scan: true, functional: false, reach: [{ tap: { role: 'button', name: '/^Note/' } }], checks: [{ visible: { role: 'textbox', name: 'Note', exact: true } }] },
    },
    checks: [{ visible: addDialog }],
    flows: [
      {
        name: 'fits above the on-screen keyboard',
        about: 'Writing a note: the sheet (phone) or popover (wide) stays above the keyboard, field and button both, and goes back when the keyboard closes.',
        ops: [
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(0)) },
          { tap: { role: 'button', name: '/^Note/' } },
          { focus: noteBox },
          { measure: { as: 'before', what: 'bottom', target: addDialog, until: { op: '>', value: 0 } } },
          { do: { name: 'shell.keyboard', args: { height: 420 } } },
          { measure: { as: 'box', what: 'bottom', target: noteBox, until: { op: '<=', value: 420 } } },
          { measure: { as: 'save', what: 'bottom', target: { role: 'button', name: '/^Add to/', in: addDialog }, until: { op: '<=', value: 420 } } },
          { measure: { as: 'top', what: 'top', target: addDialog, until: { op: '>=', value: 0 } } },
          { do: { name: 'shell.keyboard' } },
          { measure: { as: 'after', what: 'bottom', target: addDialog, until: { op: '==', value: '{before}' } } },
          { visible: noteBox },
        ],
      },
      {
        name: 'eat-out',
        about: 'Eat out plans "Eat out" when no restaurant is given, and with a name plans "Eat out: Pizzeria"; selecting it and Remove takes it off again',
        ops: [
          guard(day(3)),
          guard(day(4)),
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(3)) },
          { tap: { role: 'button', name: '/^Eat out/' } },
          { tap: { role: 'button', name: '/^Add to .* dinner$/' } },
          { visible: { text: 'Eat out', exact: true, in: slot(day(3)) } },
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', where: { free_text: 'Eat out' }, count: 1 } },
          { tap: addDinnerIn(day(4)) },
          { tap: { role: 'button', name: '/^Eat out/' } },
          { fill: { role: 'textbox', name: 'Restaurant', value: 'Pizzeria' } },
          { tap: { role: 'button', name: '/^Add to .* dinner$/' } },
          { visible: { text: 'Eat out: Pizzeria', exact: true } },
          // select it first: wide screens show tonight's dinner (with its own Remove) until the new dish is the selection (?day=&meal=)
          { tap: { css: 'a[href^="/meals?day="]', hasText: 'Eat out: Pizzeria' } },
          { url: '/\\/meals\\?day=/' },
          { visible: remove },
          { tap: { ...remove, nth: 0 } },
          { count: { text: 'Eat out: Pizzeria', exact: true, n: 0 } },
        ],
      },
      {
        name: 'note',
        about: 'a free-text note is planned as typed',
        layouts: phone,
        ops: [
          guard(day(3)),
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(3)) },
          { tap: { role: 'button', name: '/^Note/' } },
          { fill: { role: 'textbox', name: 'Note', exact: true, value: "Tacos at Grandma's" } },
          { tap: { role: 'button', name: '/^Add to .* dinner$/' } },
          { visible: { text: "Tacos at Grandma's", exact: true } },
        ],
      },
      {
        name: 'other',
        about: 'Add… opens on Dinner; switched to Other, the dish is planned on that day in its own row labelled Other, and the dinner stays open',
        ops: [
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}' }, undo: [{ api: { method: 'DELETE', path: '/api/meals/{planWeek+3d}/other' } }] },
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(3)) },
          { attr: { target: { role: 'button', name: 'Dinner', exact: true, in: addDialog }, name: 'aria-pressed', equals: 'true' } },
          { tap: { role: 'button', name: 'Other', exact: true, in: addDialog } },
          { tap: { role: 'button', name: '/^Note/' } },
          { fill: { role: 'textbox', name: 'Note', exact: true, value: 'Bake banana bread' } },
          { tap: { role: 'button', name: '/^Add to .* under Other$/' } },
          { visible: { role: 'link', name: '/Other ?Bake banana bread/' } },
          { visible: addDinnerIn(day(3)) },
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', where: { meal: 'other' }, count: 1 } },
        ],
      },
      {
        name: 'leftovers',
        about: 'Leftovers offers "Just leftovers" and the earlier dinners; picking one plans "Leftovers: <dish>"',
        layouts: phone,
        ops: [
          // a dinner earlier this week to pick (the seeded one is in last week's plan on the phone, not this week's on wide screens);
          // the picks are newest first, so the planted one is nth 0 on every device
          plant(day(1), { recipe_id: 'rcp-fajitas', position: 0 }),
          guard(day(3)),
          guard(day(4)),
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(3)) },
          { tap: { role: 'button', name: '/^Leftovers/' } },
          { visible: { role: 'button', name: '/Just leftovers/' } },
          { visible: { role: 'button', name: '/Sheet-pan chicken fajitas/', in: addDialog, nth: 0 } },
          { tap: { role: 'button', name: '/Just leftovers/' } },
          { visible: { role: 'link', name: 'Leftovers', in: slot(day(3)) } },
          { tap: addDinnerIn(day(4)) },
          { tap: { role: 'button', name: '/^Leftovers/' } },
          { tap: { role: 'button', name: '/Sheet-pan chicken fajitas/', in: addDialog, nth: 0 } },
          { visible: { role: 'link', name: 'Leftovers: Sheet-pan chicken fajitas' } },
          // both rows show before they are saved: the cleanup above must not run ahead of the writes
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', count: 1 } },
          { api: { path: '/api/meals?from={planWeek+4d}&to={planWeek+4d}', pick: 'entries', count: 1 } },
        ],
      },
      {
        name: 'meal-and-back',
        about: 'phone: the choices are a bottom sheet on top of the page with 44 px rows; the Meal switch changes which meal the note is added to; Back returns to the choices',
        layouts: phone,
        ops: [
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(3)) },
          { visible: addDialog },
          { topmost: addDialog },
          { box: { target: { role: 'button', name: '/^Recipe/' }, minH: 44 } },
          { tap: { role: 'button', name: 'Breakfast', exact: true, in: addDialog } },
          { attr: { target: { role: 'button', name: 'Breakfast', exact: true, in: addDialog }, name: 'aria-pressed', equals: 'true' } },
          { tap: { role: 'button', name: '/^Note/' } },
          { visible: { role: 'button', name: '/^Add to .* breakfast$/' } },
          { tap: { role: 'button', name: 'Back', exact: true } },
          { visible: { role: 'button', name: '/^Recipe/' } },
          { count: { css: '[data-mslot]', min: 1 } },
        ],
      },
      {
        name: 'popover-position',
        about: 'wide: the popover opens next to the tapped Add… item, inside the viewport (not parked at 0,0); Escape closes it and nothing is added',
        layouts: wide,
        ops: [
          { goto: '/meals?week={planWeek}' },
          { visible: addDinnerIn(day(0)) },
          { inViewport: addDinnerIn(day(0)) },
          { measure: { as: 'iLeft', what: 'left', target: { ...addDinnerIn(day(0)) } } },
          { measure: { as: 'iTop', what: 'top', target: addDinnerIn(day(0)) } },
          { measure: { as: 'iRight', what: 'right', target: addDinnerIn(day(0)) } },
          { measure: { as: 'iBottom', what: 'bottom', target: addDinnerIn(day(0)) } },
          { tap: addDinnerIn(day(0)) },
          { visible: addDialog },
          // positioned, no longer parked at the origin
          { measure: { as: 'pLeft', what: 'left', target: addDialog, until: { op: '>', value: 0 } } },
          { measure: { as: 'pTop', what: 'top', target: addDialog } },
          { measure: { as: 'pRight', what: 'right', target: addDialog } },
          { measure: { as: 'pBottom', what: 'bottom', target: addDialog } },
          { measure: { as: 'vw', what: 'innerWidth' } },
          { measure: { as: 'vh', what: 'innerHeight' } },
          { compare: { a: '{pLeft}', op: '>=', b: 0 } },
          { compare: { a: '{pTop}', op: '>=', b: 0 } },
          { compare: { a: '{pRight}', op: '<=', b: '{vw+1}' } },
          { compare: { a: '{pBottom}', op: '<=', b: '{vh+1}' } },
          { do: { name: 'meals.nextTo', args: { item: { left: '{iLeft}', top: '{iTop}', right: '{iRight}', bottom: '{iBottom}' }, pop: { left: '{pLeft}', top: '{pTop}', right: '{pRight}', bottom: '{pBottom}' } } } },
          { press: 'Escape' },
          { notVisible: addDialog },
          { visible: addDinnerIn(day(0)) },
        ],
      },
    ],
  },

  // ============================================================================================================== recipe picking
  {
    id: 'meals.recipe-pick',
    title: 'Pick a recipe for a meal',
    description: 'Add > Recipe opens Recipes in pick mode (/recipes?pick=DAY&meal=MEAL): search, tap a recipe and it is planned and you are back on Meals, at that day (selected beside the list on wide screens, scrolled to on the phone).',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/meals?week=2026-11-02' }, { tap: { role: 'button', name: '/Add…$/' } }, { tap: { role: 'button', name: '/^Recipe/' } }],
    states: { default: {} },
    checks: [{ url: '/\\/recipes\\?pick=/' }, { visible: { role: 'searchbox', name: 'Search recipes' } }],
    flows: [
      {
        name: 'plan-from-recipes',
        about: 'leaving the picker without choosing returns to Meals and plans nothing; then Add > Recipe, search, tap a recipe: it is planned and Meals shows it (wide: selected beside the list; phone: back on the list at that day)',
        ops: [
          guard(day(3)),
          { goto: '/meals?week={planWeek}' },
          { tap: addDinnerIn(day(3)) },
          { tap: { role: 'button', name: '/^Recipe/' } },
          { url: '/\\/recipes\\?pick=/' },
          { back: true },
          { url: '/\\/meals/' },
          { visible: addDinnerIn(day(3)) },
          { tap: addDinnerIn(day(3)) },
          { tap: { role: 'button', name: '/^Recipe/' } },
          { url: '/\\/recipes\\?pick=/' },
          { text: 'Pick dinner for' },
          { fill: { role: 'searchbox', name: 'Search recipes', value: 'Greek' } },
          { tap: { role: 'button', name: '/Greek chicken bowls/' } },
          // wide: the new dish is selected beside the list; phone: back on the plan list, at that day
          { url: '/\\/meals\\?day=/', layouts: wide },
          { visible: remove, layouts: wide },
          { url: '/\\/meals$/', layouts: phone },
          { inViewport: { role: 'link', name: '/Greek chicken bowls/', nth: 0 }, layouts: phone },
          { visible: { role: 'link', name: '/Greek chicken bowls/', nth: 0 } },
        ],
      },
    ],
  },

  // ===================================================================================================================== detail
  {
    id: 'meals.detail',
    title: 'Planned meal detail',
    description:
      'A planned recipe meal: the recipe (art, tags, prep/cook times, servings, ingredients with a servings stepper, steps, last cooked), Start cooking, Add to Groceries under it, favourite and Remove with Undo. Beside the list on wide screens; its own screen with a Back button on the phone. The frame also shows a QR icon on the recipe image that opens an enlarged QR code sheet for the original recipe.',
    routes: [],
    owns: DETAIL_SRC,
    reach: [{ goto: '/meals?day=2026-10-12&meal=dinner' }],
    states: {
      default: { about: 'Monday dinner, fajitas', checks: [{ visible: { text: 'Sheet-pan chicken fajitas' } }, { visible: { role: 'link', name: 'Start cooking' } }, { visible: { role: 'button', name: 'Add to Groceries', exact: true } }, { visible: { role: 'group', name: 'Servings' } }] },
    },
    checks: [],
    flows: [
      {
        name: 'remove-undo',
        about: 'Remove takes the dish off the plan with a toast offering Undo (on the phone Remove returns to the list); Undo puts it back; Remove again leaves it gone',
        ops: [
          plant(day(3), { recipe_id: 'rcp-greek-bowls', position: 0 }),
          { goto: '/meals?week={planWeek}' },
          { tap: { role: 'link', name: '/Greek chicken bowls/', nth: 0 } },
          { visible: remove },
          { tap: { ...remove, nth: 0 } },
          { visible: status('/Removed Greek chicken bowls/') },
          { count: { role: 'link', name: '/Greek chicken bowls/', n: 0 } },
          undoIn('/Removed Greek chicken bowls/'),
          { visible: { role: 'link', name: '/Greek chicken bowls/', nth: 0 } },
          { tap: { role: 'link', name: '/Greek chicken bowls/', nth: 0 } },
          { tap: { ...remove, nth: 0 } },
          { count: { role: 'link', name: '/Greek chicken bowls/', n: 0 } },
        ],
      },
      {
        name: 'select-and-back',
        about: 'tapping a dish selects it (wide: highlighted beside the list, ?day=&meal= in the url) or opens its screen (phone: Back returns to the list); the second dinner of a day is its own selection (&pos=1)',
        ops: [
          { goto: '/meals' },
          { tap: { role: 'link', name: '/Rigatoni alla vodka/' } },
          { url: '/\\/meals\\?day=2026-10-13&meal=dinner/' },
          { attr: { target: { role: 'link', name: '/Rigatoni alla vodka/' }, name: 'aria-current', equals: 'true' }, layouts: wide },
          { visible: { role: 'heading', name: 'Rigatoni alla vodka' } },
          { visible: remove },
          { tap: { role: 'link', name: 'Back', exact: true }, layouts: phone },
          { url: '/\\/meals$/', layouts: phone },
          { visible: { role: 'link', name: '/Rigatoni alla vodka/' }, layouts: phone },
          { tap: { role: 'link', name: '/Glazed chicken/i' } },
          { url: '/pos=1/' },
          { visible: { role: 'heading', name: 'Glazed chicken' } },
        ],
      },
      {
        name: 'servings-and-cook',
        about: 'phone: the ingredient list scales with the servings stepper, and Start cooking opens cook mode at the shown servings',
        layouts: phone,
        ops: [
          { goto: '/meals?day=2026-10-12&meal=dinner' },
          { read: { as: 'serves', target: { css: 'output', in: { role: 'group', name: 'Servings' } }, regex: '(\\d+)', number: true } },
          { tap: { role: 'button', name: 'More Servings' } },
          { text: '{serves+1} servings' },
          { tap: { role: 'button', name: 'Less Servings' } },
          { text: '{serves} servings' },
          { attr: { target: { role: 'link', name: 'Start cooking' }, name: 'href', matches: '/recipes/rcp-fajitas/cook\\?servings=\\d+' } },
          { tap: { role: 'link', name: 'Start cooking' } },
          { url: '/\\/recipes\\/rcp-fajitas\\/cook/' },
        ],
      },
      {
        name: 'favourite',
        about: 'the heart toggles the recipe\'s favourite (and back)',
        layouts: phone,
        ops: [
          { api: { path: '/api/recipes/rcp-rigatoni' }, undo: [{ api: { method: 'PATCH', path: '/api/recipes/rcp-rigatoni', body: { favourite: false } } }] },
          { goto: '/meals?day=2026-10-13&meal=dinner' },
          { attr: { target: { role: 'button', name: 'Add to favourites' }, name: 'aria-pressed', equals: 'false' } },
          { tap: { role: 'button', name: 'Add to favourites' } },
          { attr: { target: { role: 'button', name: 'Remove from favourites' }, name: 'aria-pressed', equals: 'true' } },
          { api: { path: '/api/recipes/rcp-rigatoni', status: 200 } },
          { tap: { role: 'button', name: 'Remove from favourites' } },
          { visible: { role: 'button', name: 'Add to favourites' } },
        ],
      },
      {
        name: 'cooked-state',
        about: 'a recipe never cooked says "Not cooked yet"; marking the planned dinner cooked turns it into "Last cooked"',
        layouts: phone,
        ops: [
          { api: { method: 'POST', path: '/api/recipes', body: { title: 'Test dish {tag}', servings: 4, ingredients: [{ raw: '2 cups rice' }], steps: ['Cook it.'] }, as: 'dish' }, undo: [{ api: { method: 'DELETE', path: '/api/recipes/{dish.id}' } }] },
          { api: { method: 'PUT', path: '/api/meals/{planWeek+3d}/dinner', body: { recipe_id: '{dish.id}', position: 0 }, as: 'entry' }, undo: [clearDinner(day(3))] },
          { goto: '/meals?day={planWeek+3d}&meal=dinner' },
          { text: 'Not cooked yet' },
          { api: { method: 'POST', path: '/api/meals/{entry.id}/cooked', body: { cooked: true } } },
          { reload: true },
          { text: 'Last cooked' },
          { notText: 'Not cooked yet' },
        ],
      },
      {
        name: 'meal-notes',
        about: 'a planned recipe shows only Add notes; a saved note shows high on the page and survives a reload, can be edited and removed (with Undo), and the dish keeps its recipe',
        ops: [
          plant(day(3), { recipe_id: 'rcp-greek-bowls', position: 0 }),
          { goto: '/meals?day={planWeek+3d}&meal=dinner' },
          { tap: { role: 'button', name: 'Add notes' } },
          { fill: { role: 'textbox', name: 'Notes and substitutions', value: 'potatoes and green beans' } },
          { tap: { role: 'button', name: 'Save note' } },
          { visible: { text: 'potatoes and green beans', exact: true } },
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', where: { note: 'potatoes and green beans', recipe_id: 'rcp-greek-bowls' }, count: 1 } },
          { reload: true },
          { inViewport: { text: 'potatoes and green beans', exact: true } },
          { tap: { role: 'button', name: 'Edit note' } },
          { fill: { role: 'textbox', name: 'Notes and substitutions', value: 'rice instead' } },
          { tap: { role: 'button', name: 'Save note' } },
          { visible: { text: 'rice instead', exact: true } },
          { tap: { role: 'button', name: 'Edit note' } },
          { tap: { role: 'button', name: 'Remove note' } },
          { visible: { role: 'button', name: 'Add notes' } },
          undoIn('Note removed'),
          { visible: { text: 'rice instead', exact: true } },
          { visible: { role: 'heading', name: 'Greek chicken bowls' } },
        ],
      },
      {
        name: 'empty-slot-add',
        about: 'an empty slot says so and offers the add choices for that meal',
        ops: [
          { goto: '/meals?day=2026-12-21&meal=dinner' },
          { visible: { text: 'Nothing planned here' } },
          { tap: { role: 'button', name: '/^Add…$/' } },
          { visible: addDialog },
          { visible: { role: 'button', name: '/^Recipe/' } },
        ],
      },
      {
        name: 'phone-load-error',
        about: 'phone: when the day cannot be loaded the screen says so and Try again fetches it',
        layouts: phone,
        ops: [
          // 500, not an aborted connection (see week-load-error: going offline refreshes behind the test's back and takes Try again away)
          // the failure below is a network op: on phone it runs without the service worker (shell.withoutServiceWorker says why)
          { do: { name: 'shell.withoutServiceWorker' } },
          { network: { match: '/\\/api\\/meals\\?/', fulfill: { status: 500 } } },
          { goto: '/meals?day=2026-10-12&meal=dinner' },
          { visible: { text: 'Couldn’t load this meal' } },
          { network: { match: '/\\/api\\/meals\\?/', off: true } },
          { tap: { role: 'button', name: 'Try again' } },
          { visible: remove },
        ],
      },
      {
        name: 'frame-recipe-qr',
        about: 'a paired frame shows a QR icon on the recipe image (photo or emoji) when the recipe has a source URL; tapping it opens an enlarged QR code sheet on both the meal detail pane and the recipe page, and the image loads. A recipe without a source shows no icon.',
        session: 'frame',
        layouts: wide,
        ops: [
          { goto: '/meals?day=2026-10-12&meal=dinner' },
          { visible: { role: 'button', name: 'Show QR code for the original recipe' } },
          { count: { role: 'img', name: 'QR code for the original recipe', n: 0 } },
          { tap: { role: 'button', name: 'Show QR code for the original recipe' } },
          { visible: { role: 'dialog', name: 'Sheet-pan chicken fajitas' } },
          { visible: { role: 'img', name: 'QR code for the original recipe' } },
          { do: { name: 'meals.imageLoaded', args: { alt: 'QR code for the original recipe' } } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: 'Sheet-pan chicken fajitas' } },
          { goto: '/recipes/rcp-fajitas' },
          { visible: { role: 'button', name: 'Show QR code for the original recipe' } },
          { count: { role: 'img', name: 'QR code for the original recipe', n: 0 } },
          { tap: { role: 'button', name: 'Show QR code for the original recipe' } },
          { visible: { role: 'dialog', name: 'Sheet-pan chicken fajitas' } },
          { visible: { role: 'img', name: 'QR code for the original recipe' } },
          { do: { name: 'meals.imageLoaded', args: { alt: 'QR code for the original recipe' } } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: 'Sheet-pan chicken fajitas' } },
          // recipe without a source URL shows no QR icon
          { goto: '/recipes/rcp-chili' },
          { visible: { role: 'heading', name: 'Slow-cooker chili' } },
          { count: { role: 'button', name: 'Show QR code for the original recipe', n: 0 } },
        ],
      },
      {
        name: 'no-qr-icon-off-frame',
        about: 'phones and laptops never show the QR icon on a recipe with a source URL',
        ops: [
          { goto: '/recipes/rcp-fajitas' },
          { visible: { role: 'heading', name: 'Sheet-pan chicken fajitas' } },
          { count: { role: 'button', name: 'Show QR code for the original recipe', n: 0 } },
        ],
      },
    ],
  },

  // ================================================================================================================= note editing
  {
    id: 'meals.note-edit',
    title: 'Meal note',
    description: 'A free-text meal (Turkey wraps, Leftovers, Eat out) is a note: edit the text and Save, or Remove (with Undo).',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/meals?day=2026-10-12&meal=lunch' }],
    states: { default: { about: 'Monday lunch, a note' } },
    checks: [{ visible: { role: 'textbox', name: 'Meal note' } }, { visible: { role: 'button', name: '/^Remove$/' } }, { visible: { role: 'button', name: 'Save' } }],
    flows: [
      {
        name: 'edit-save-remove',
        about: 'phone: editing the note enables Save and Save updates the plan; Remove on a note offers Undo, which puts the same text back',
        layouts: phone,
        ops: [
          plant(day(3), { free_text: 'Soup {tag}' }),
          { goto: '/meals?day={planWeek+3d}&meal=dinner' },
          { value: { target: { role: 'textbox', name: 'Meal note' }, equals: 'Soup {tag}' } },
          { attr: { target: { role: 'button', name: 'Save' }, name: 'disabled', matches: '^' } },
          { fill: { role: 'textbox', name: 'Meal note', value: 'Stew {tag}' } },
          { tap: { role: 'button', name: 'Save' } },
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', where: { free_text: 'Stew {tag}' }, count: 1 } },
          { attr: { target: { role: 'button', name: 'Save' }, name: 'disabled', matches: '^' } },
          { tap: remove },
          { visible: status('/Removed Stew/') },
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', where: { free_text: 'Stew {tag}' }, count: 0 } },
          undoIn('/Removed Stew/'),
          { api: { path: '/api/meals?from={planWeek+3d}&to={planWeek+3d}', pick: 'entries', where: { free_text: 'Stew {tag}' }, count: 1 } },
        ],
      },
    ],
  },

  // ================================================================================================================= shop the week
  {
    id: 'meals.shop-week',
    title: 'Shop for the week',
    description:
      "Collects the week's planned recipes' ingredients into Groceries: a switch per meal to leave one out, combined and scaled lines to tick, lines already on Groceries (On list / In cart tags) and the Pantry group (Select all / Clear all) start unticked, and Add N items to Groceries.",
    routes: [],
    sheets: ['shop-week'],
    owns: SHOP_SRC,
    reach: [{ goto: '/meals' }, { tap: shopChip('2026-10-12') }],
    states: {
      default: { about: 'this week, as seeded', checks: [{ visible: { role: 'switch', name: '/^Shop for /' } }, { visible: { text: 'Combined from' } }, { visible: { role: 'button', name: '/^Add \\d+ items? to Groceries$/' } }] },
    },
    checks: [{ visible: shopDialog }],
    flows: [
      {
        name: 'shop-for-the-week',
        about: 'phone: leaving one meal out sends the rest, items already on the list are not added again, pantry staples and listed lines start unticked, turning every meal off leaves nothing to buy (Add disabled), and Add sends only the ticked lines to Groceries',
        layouts: phone,
        ops: [
          { api: { method: 'POST', path: '/api/recipes', body: { title: 'Test dish {tag}', servings: 4, ingredients: [{ raw: '2 cups mango{tag}' }, { raw: '1 tbsp honey' }], steps: ['Mix everything.'] }, as: 'custom' }, undo: [{ do: { name: 'meals.removeGroceries', args: { match: 'mango{tag}' } } }, { api: { method: 'DELETE', path: '/api/recipes/{custom.id}' } }] },
          plant(shopDay(0), { recipe_id: 'rcp-fajitas', position: 0 }),
          plant(shopDay(1), { recipe_id: '{custom.id}', position: 0 }),
          plant(shopDay(2), { recipe_id: 'rcp-rigatoni', position: 0 }),
          { goto: '/meals?week={shopWeek}' },
          { tap: shopChip('{shopWeek}') },
          { visible: { role: 'switch', name: 'Shop for Sheet-pan chicken fajitas', in: shopDialog } },
          // the sour cream in the fajitas is already on Groceries: unticked, and it stays that way
          { attr: { target: { role: 'checkbox', name: '/^Sour cream/', in: shopDialog }, name: 'aria-checked', equals: 'false' } },
          { text: 'Already on your list' },
          { visible: { text: '/^Pantry · \\d+/', in: shopDialog } },
          { visible: { role: 'button', name: '/^(Select|Clear) all$/', in: shopDialog } },
          // leave one meal out
          { tap: { role: 'switch', name: 'Shop for Rigatoni alla vodka', in: shopDialog } },
          { attr: { target: { role: 'switch', name: 'Shop for Rigatoni alla vodka', in: shopDialog }, name: 'aria-checked', equals: 'false' } },
          { visible: { text: 'Combined from 2 meals', in: shopDialog } },
          { attr: { target: { role: 'checkbox', name: 'mango{tag}', in: shopDialog }, name: 'aria-checked', equals: 'true' } },
          // every meal off: nothing to buy, and Add is disabled
          { tap: { role: 'switch', name: 'Shop for Sheet-pan chicken fajitas', in: shopDialog } },
          { tap: { role: 'switch', name: 'Shop for Test dish {tag}', in: shopDialog } },
          { visible: { text: 'Every meal is turned off, so there is nothing to buy.', in: shopDialog } },
          { visible: { text: 'Combined from 0 meals', in: shopDialog } },
          { attr: { target: { role: 'button', name: '/^Add \\d+ items? to Groceries$/', in: shopDialog }, name: 'disabled', matches: '^' } },
          // back on: the fajitas (sour cream still unticked) and the custom dish (mango ticked)
          { tap: { role: 'switch', name: 'Shop for Sheet-pan chicken fajitas', in: shopDialog } },
          { tap: { role: 'switch', name: 'Shop for Test dish {tag}', in: shopDialog } },
          { visible: { text: 'Combined from 2 meals', in: shopDialog } },
          { attr: { target: { role: 'checkbox', name: '/^Sour cream/', in: shopDialog }, name: 'aria-checked', equals: 'false' } },
          { attr: { target: { role: 'checkbox', name: 'mango{tag}', in: shopDialog }, name: 'aria-checked', equals: 'true' } },
          { tap: { role: 'button', name: '/^Add \\d+ items? to Groceries$/', in: shopDialog } },
          { notVisible: shopDialog },
          { visible: status('/^Added \\d+ to Groceries$/') },
          // Groceries: the new lines are there, and sour cream is still listed once
          { goto: '/lists/groceries' },
          { count: { role: 'checkbox', name: 'mango{tag}', n: 1 } },
          { count: { role: 'checkbox', name: 'Sour cream', exact: true, n: 1 } },
        ],
      },
      {
        name: 'no-recipes',
        about: 'a week without recipes says so',
        layouts: phone,
        ops: [{ goto: '/meals?week=2027-02-01' }, { tap: shopChip('2027-02-01') }, { visible: { text: 'No recipes planned this week.', in: shopDialog } }, { text: 'Combined from 0 meals' }, { press: 'Escape' }, { notVisible: shopDialog }],
      },
    ],
  },

  // ===================================================================================================================== drag
  {
    id: 'meals.drag',
    title: 'Move meals by dragging',
    description:
      'Drag a dish onto another day to move it, onto another dish to swap (a mouse on wide screens; on touch press and hold, then drag). The lifted dish is a small pill, slots light up, a toast offers Undo; Escape cancels; dropping on its own slot does nothing.',
    routes: [],
    owns: DRAG_SRC,
    reach: [{ goto: '/meals' }],
    states: { default: { about: 'planned dishes are on screen, with the "Press and hold to move" hint for assistive tech' } },
    checks: [{ visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } }, { attr: { target: { role: 'link', name: '/Sheet-pan chicken fajitas/' }, name: 'aria-describedby', equals: 'meal-drag-hint' } }],
    flows: [
      {
        name: 'move-undo',
        about: 'mouse: drag a dinner to an empty day: the other slots light up, the pill is compact, the drop moves it (and does not follow the link); Undo moves it back',
        layouts: wide,
        ops: [
          plant(day(0), { recipe_id: 'rcp-rigatoni' }),
          guard(day(1)),
          { goto: '/meals?week={planWeek}' },
          { visible: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(0)) } },
          { drag: { from: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(0)) }, to: slot(day(1)), end: 'hold' } },
          // the lifted dish is a compact pill, not a copy of the card, so it does not cover the slot it is dropped on
          { box: { target: ghost, maxW: 224, maxH: 56 } },
          firstSlotLit(),
          { pointer: { action: 'up' } },
          { visible: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(1)) } },
          { count: { role: 'link', in: slot(day(0)), n: 0 } },
          { visible: status('/^Moved Rigatoni alla vodka to \\w+ dinner/') },
          { url: '/\\/meals/' }, // the drop did not follow the recipe link
          undoIn('/^Moved Rigatoni alla vodka to \\w+ dinner/'),
          { visible: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(0)) } },
          { count: { role: 'link', in: slot(day(1)), n: 0 } },
        ],
      },
      {
        name: 'swap-undo',
        about: 'mouse: drop a dinner on a filled day to swap the two; Undo swaps them back',
        layouts: wide,
        ops: [
          plant(day(0), { recipe_id: 'rcp-rigatoni' }),
          plant(day(1), { free_text: 'Soup night' }),
          { goto: '/meals?week={planWeek}' },
          { visible: { text: 'Soup night', in: slot(day(1)) } },
          { drag: { from: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(0)) }, to: slot(day(1)) } },
          { visible: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(1)) } },
          { visible: { text: 'Soup night', in: slot(day(0)) } },
          { visible: status('/^Swapped Rigatoni alla vodka with Soup night/') },
          undoIn('/^Swapped Rigatoni alla vodka with Soup night/'),
          { visible: { role: 'link', name: '/Rigatoni alla vodka/', in: slot(day(0)) } },
          { visible: { text: 'Soup night', in: slot(day(1)) } },
        ],
      },
      {
        name: 'cancel-and-own-slot',
        about: 'mouse: Escape while dragging cancels, and dropping a dish back on its own slot does nothing; nothing moves and no toast appears',
        layouts: wide,
        ops: [
          plant(day(0), { free_text: 'Pancakes' }),
          guard(day(1)),
          { goto: '/meals?week={planWeek}' },
          { visible: { text: 'Pancakes', exact: true, in: slot(day(0)) } },
          { drag: { from: { text: 'Pancakes', exact: true, in: slot(day(0)) }, to: slot(day(1)), end: 'hold' } },
          firstSlotLit(),
          { press: 'Escape' },
          { pointer: { action: 'up' } },
          { visible: { text: 'Pancakes', in: slot(day(0)) } },
          { visible: { role: 'button', name: '/Add…$/', in: slot(day(1)) } },
          noToast('/Moved|Swapped/'),
          { count: { css: liftedSlots, n: 0 } },
          // dropped on its own slot
          { drag: { from: { text: 'Pancakes', exact: true, in: slot(day(0)) }, to: slot(day(0)) } },
          { visible: { text: 'Pancakes', in: slot(day(0)) } },
          noToast('/Moved|Swapped/'),
        ],
      },
      {
        name: 'touch-long-press',
        about: 'touch: a movement before the hold fires is a scroll (nothing lifts); a long press lifts the dish, the pill rides above the finger, a drop moves it',
        layouts: phone,
        ops: [
          plant(day(0), { free_text: 'Curry' }),
          guard(day(1)),
          { goto: '/meals?week={planWeek}' },
          { visible: { text: 'Curry', exact: true, in: slot(day(0)) } },
          { inViewport: { text: 'Curry', exact: true, in: slot(day(0)) } },
          { inViewport: slot(day(1)) },
          // moving before the hold fires is a scroll: nothing is lifted
          { pointer: { mode: 'touch', action: 'down', at: { text: 'Curry', exact: true, in: slot(day(0)) } } },
          { pointer: { mode: 'touch', action: 'move', offset: { y: 30 } } },
          { sleep: 500 },
          { count: { css: liftedSlots, n: 0 } },
          { pointer: { mode: 'touch', action: 'up' } },
          // a long press lifts it (~350 ms)
          { pointer: { mode: 'touch', action: 'down', at: { text: 'Curry', exact: true, in: slot(day(0)) } } },
          firstSlotLit(),
          { pointer: { mode: 'touch', action: 'move', at: slot(day(1)) } },
          // on touch the pill rides above the finger (about 48 px), so the slot under the finger stays visible
          { box: { target: ghost, maxW: 224 } },
          { do: { name: 'meals.ghostAboveFinger', args: { slot: `${day(1)}|dinner` } } },
          { pointer: { mode: 'touch', action: 'up', at: slot(day(1)) } },
          { visible: { text: 'Curry', in: slot(day(1)) } },
          { visible: status('/^Moved Curry to \\w+ dinner/') },
        ],
      },
    ],
  },
];
