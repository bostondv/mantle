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
const firstSlotLit = (): Check => ({ attr: { target: { css: '[data-mslot]' }, name: 'class', matches: 'target|over' } });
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
    ],
  },
];
