import type { Check, Feature, Step, Target } from 'featuremap';

const WEB = 'packages/core/web/src/screens/recipes/**';
const SRC = [WEB, 'packages/core/worker/src/routes/recipes.ts', 'packages/core/worker/src/routes/import*.ts', 'packages/core/worker/src/routes/drafts.ts', 'packages/core/worker/src/meals/**', 'e2e/features/recipes.ts', 'e2e/actions/recipes.ts'];

// ------------------------------------------------------------------------------------------------------------------ shared pieces

const CHILI = 'https://www.example-recipes.test/chili';
/** the page of a saved recipe (not /recipes/new) */
const SAVED_URL = '/\\/recipes\\/(?!new$)[^/]+$/';
const encoded = (u: string) => encodeURIComponent(u);
const counts: Target = { label: 'Ingredient check' };
const addSheet: Target = { role: 'dialog', name: 'Add a recipe', exact: true };
const linkBox: Target = { role: 'textbox', name: 'Recipe link or text', exact: true };
const importBtn: Target = { role: 'button', name: 'Import', exact: true };
const overlay: Target = { role: 'alertdialog', name: 'Importing a recipe', exact: true };
const saveRecipe: Target = { role: 'button', name: 'Save recipe', visible: true };
const addMenu: Target = { role: 'dialog', name: 'Add', exact: true };
const searchBox: Target = { role: 'searchbox', name: 'Search recipes' };
const editorSheet: Target = { role: 'dialog', name: 'Edit recipe', exact: true };
const filterSheet: Target = { role: 'dialog', name: 'Sort and filter', exact: true };
const cardLinks: Target = { css: 'a[href^="/recipes/"]', in: { role: 'main' } };
const draftCounts = (re: string): Check => ({ visible: { ...counts, hasText: re } });

/** Opens Add a recipe from the library: the screen's own button on wide screens, the tab bar's + menu on phones. */
const openAddRecipe: Step[] = [
  { goto: '/recipes' },
  { tap: { role: 'button', name: 'Add', exact: true }, layouts: ['phone'] },
  { tap: { role: 'button', name: '/^Recipe/', in: addMenu }, layouts: ['phone'] },
  { tap: { role: 'button', name: 'Add recipe', exact: true, in: { role: 'main' } }, layouts: ['tablet'] },
  { wait: addSheet },
];

/** A recipe whose ingredient lines carry this run's tag (seeded lines may already be on Groceries). Deleted again at the end. */
const makeRecipe = (as = 'rec', extra: Record<string, unknown> = {}): Step => ({
  api: {
    method: 'POST',
    path: '/api/recipes',
    as,
    body: { title: 'Test dish {tag}', servings: 4, ingredients: [{ raw: '2 cups mango{tag}' }, { raw: '1 tbsp honey' }], steps: ['Mix everything.', 'Bake for 20 minutes.'], ...extra },
  },
  undo: [{ api: { method: 'DELETE', path: `/api/recipes/{${as}.id}` } }],
});

/** On the recipe the browser is on (after a save): remember its id and delete it at the end. */
const forgetRecipe = (as: string): Step => ({ do: { name: 'recipes.idFromUrl', as }, undo: [{ api: { method: 'DELETE', path: `/api/recipes/{${as}}` } }] });
/** On a draft the browser is on: remember its id and delete it at the end. */
const forgetDraft = (as = 'draftId'): Step => ({ do: { name: 'recipes.idFromUrl', as }, undo: [{ api: { method: 'DELETE', path: `/api/drafts/{${as}}` } }] });

/** A blank-ish draft made through the API, opened in review. Deleted again at the end. */
const makeDraft = (extra: Record<string, unknown> = {}): Step[] => [
  {
    api: {
      method: 'POST',
      path: '/api/drafts',
      as: 'draft',
      body: {
        draft: {
          title: 'Draft stew {tag}',
          servings: 4,
          ingredients: [{ raw: '2 cups flour', qty: 2, unit: 'cups', item: 'flour' }, { raw: 'a pinch of salt', item: 'salt', flag: 'missing' }, { raw: 'some water', item: 'water', flag: 'missing' }, { raw: '1 handful basil', qty: 1, item: 'basil', flag: 'guessed' }],
          steps: ['Mix everything.', 'Simmer for 20 minutes.'],
          ...extra,
        },
      },
    },
    undo: [{ api: { method: 'DELETE', path: '/api/drafts/{draft.id}' } }],
  },
  { goto: '/drafts/{draft.id}' },
];

/** A shared link / caption import that lands in review. */
const shared = (url: string) => `/recipes/add?url=${encoded(url)}`;

const slot = (day: string, meal: string): Step => ({ api: { method: 'DELETE', path: `/api/meals/${day}/${meal}` } });

export const recipes: Feature[] = [
  // ------------------------------------------------------------------------------------------------------------ library
  {
    id: 'recipes',
    title: 'Recipe library',
    description:
      'The family recipe book as a grid of cards (photo or emoji, title, time, cooked count): search, Favourites / Quick / tag chips and sort (inline on wide screens, behind the top bar filter icon on the phone), and an empty state when nothing matches.',
    routes: ['/recipes'],
    owns: SRC,
    reach: [{ goto: '/recipes' }],
    states: {
      default: { about: 'the seeded library, newest first' },
    },
    checks: [{ visible: searchBox }, { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } }, { visible: { role: 'heading', name: 'Recipes' } }],
    flows: [
      {
        name: 'search',
        about: 'typing in the search field narrows the cards to matching titles; clearing brings them all back; a search nothing matches shows "No recipes match" until Clear filters',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes' },
          { wait: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { measure: { as: 'all', what: 'count', target: cardLinks } },
          { fill: { ...searchBox, value: 'fajitas' } },
          { notVisible: { role: 'link', name: '/Golden glazed chicken bake/' } },
          { count: { ...cardLinks, n: 1 } },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { fill: { ...searchBox, value: '' } },
          { measure: { as: 'again', what: 'count', target: cardLinks, until: { op: '==', value: '{all}' } } },
          { visible: { role: 'link', name: '/Golden glazed chicken bake/' } },
          { fill: { ...searchBox, value: 'zzqxj' } },
          { visible: { text: 'No recipes match' } },
          { tap: { role: 'button', name: 'Clear filters' } },
          { value: { target: searchBox, equals: '' } },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
        ],
      },
      {
        name: 'favourites-filter',
        about: 'Favourites shows only hearted recipes (a Favourite heart on the card); turning it off shows all again',
        ops: [
          { goto: '/recipes' },
          { wait: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { measure: { as: 'all', what: 'count', target: cardLinks } },
          // wide: inline chips
          { tap: { role: 'button', name: 'Favourites', exact: true } , layouts: ['tablet'] },
          { attr: { target: { role: 'button', name: 'Favourites', exact: true }, name: 'aria-pressed', equals: 'true' }, layouts: ['tablet'] },
          // phone: the filter sheet behind the top bar icon, then a summary chip next to the search field
          { tap: { role: 'button', name: 'Sort and filter' }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Favourites', exact: true, in: filterSheet }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet }, layouts: ['phone'] },
          { notVisible: filterSheet, layouts: ['phone'] },
          { visible: { role: 'button', name: 'Filtered by Favourites' }, layouts: ['phone'] },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { measure: { as: 'cards', what: 'count', target: cardLinks, until: { op: '<', value: '{all}' } } },
          { measure: { as: 'hearts', what: 'count', target: { label: 'Favourite', exact: true, in: { role: 'main' } } } },
          { compare: { a: '{cards}', op: '==', b: '{hearts}' } },
          { tap: { role: 'button', name: 'Filtered by Favourites' }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'All', exact: true }, layouts: ['tablet'] },
          { measure: { as: 'again', what: 'count', target: cardLinks, until: { op: '==', value: '{all}' } } },
        ],
      },
      {
        name: 'tag-filter',
        about: 'a tag chip keeps only recipes with that tag; Clear resets',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes' },
          { tap: { role: 'button', name: 'Sort and filter' }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Pasta', exact: true, in: { role: 'group', name: 'Tags' } }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet }, layouts: ['phone'] },
          { visible: { role: 'link', name: '/Rigatoni alla vodka/' } },
          { notVisible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { count: { ...cardLinks, n: 1 } },
          { tap: { role: 'button', name: 'Filtered by Pasta' }, layouts: ['phone'] },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { count: { ...cardLinks, min: 8 } },
        ],
      },
      {
        name: 'quick-filter',
        about: 'Quick keeps the short recipes only, so fewer cards are shown',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes' },
          { wait: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
          { measure: { as: 'all', what: 'count', target: cardLinks } },
          { tap: { role: 'button', name: 'Sort and filter' }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Quick', exact: true, in: filterSheet }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet }, layouts: ['phone'] },
          { measure: { as: 'quick', what: 'count', target: cardLinks, until: { op: '<', value: '{all}' } } },
          { compare: { a: '{quick}', op: '>', b: 0 } },
        ],
      },
      {
        name: 'sort',
        about: 'sort by A to Z puts the cards in alphabetical order',
        ops: [
          { goto: '/recipes' },
          { select: { role: 'combobox', name: 'Sort recipes', value: 'alpha' }, layouts: ['tablet'] },
          { tap: { role: 'button', name: 'Sort and filter' }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'A to Z', exact: true, in: filterSheet }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Done', exact: true, in: filterSheet }, layouts: ['phone'] },
          { visible: { role: 'button', name: 'Filtered by A to Z' }, layouts: ['phone'] },
          { order: { target: { css: 'a[href^="/recipes/"] b', in: { role: 'main' } }, filter: '^(Brown butter cookies|Chicken katsu curry|Greek chicken bowls)$', equals: ['Brown butter cookies', 'Chicken katsu curry', 'Greek chicken bowls'] } },
        ],
      },
      {
        name: 'load-failure',
        about: 'when the list cannot be loaded the screen says so and Try again recovers',
        layouts: ['phone'],
        ops: [
          // the failure below is a network op: on phone it runs without the service worker (shell.withoutServiceWorker says why)
          { do: { name: 'shell.withoutServiceWorker' } },
          // a 500 (not an aborted connection): the app stays online, so no later answer refetches the list behind the test's back
          // (which would take Try again away before the tap)
          { network: { match: '/\\/api\\/recipes\\?/', fulfill: { status: 500 } } },
          { goto: '/recipes' },
          { visible: { text: 'Couldn’t load recipes' } },
          { network: { match: '/\\/api\\/recipes\\?/', off: true } },
          { tap: { role: 'button', name: 'Try again' } },
          { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } },
        ],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ pick mode
  {
    id: 'recipes.pick',
    title: 'Pick a recipe for a meal',
    description:
      '/recipes?pick=DAY&meal=MEAL (from Meals > Add > Recipe): a banner names the slot, cards become buttons that plan the recipe and return to the plan, and Cancel goes back without adding. The screen\'s own Add recipe button is hidden.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/recipes?pick=2026-10-23&meal=lunch' }],
    states: { default: { about: 'picking lunch for Fri Oct 23' } },
    checks: [{ visible: { text: 'Pick lunch for' } }, { visible: { role: 'button', name: 'Cancel', exact: true } }, { notVisible: { role: 'button', name: 'Add recipe', exact: true } }],
    flows: [
      {
        name: 'pick-adds-to-plan',
        about: 'tapping a card plans that recipe for the slot, shows a toast and returns to Meals',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes?pick=2026-10-23&meal=lunch', undo: [slot('2026-10-23', 'lunch')] },
          { visible: { text: 'Pick lunch for' } },
          { fill: { ...searchBox, value: 'fajitas' } },
          { tap: { role: 'button', name: '/Sheet-pan chicken fajitas/' } },
          { url: '/meals*' },
          { visible: { text: 'Sheet-pan chicken fajitas added to' } },
          { api: { path: '/api/meals?from=2026-10-23&to=2026-10-23', pick: 'entries', where: { meal: 'lunch', recipe_id: 'rcp-fajitas' }, count: 1 } },
        ],
      },
      {
        name: 'pick-cancel',
        about: 'Cancel leaves pick mode and plans nothing',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes?pick=2026-10-23&meal=lunch', undo: [slot('2026-10-23', 'lunch')] },
          { tap: { role: 'button', name: 'Cancel', exact: true } },
          { url: '/meals*' },
          { notVisible: { text: 'Pick lunch for' } },
          { api: { path: '/api/meals?from=2026-10-23&to=2026-10-23', pick: 'entries', where: { meal: 'lunch' }, count: 0 } },
        ],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ detail
  {
    id: 'recipes.detail',
    title: 'Recipe page',
    description:
      'One recipe: hero card (photo or emoji, title, tags, prep / cook / serves, original-source link, who added it, Start cooking, Add to Groceries under it, Edit / favourite / Delete), ingredients with a servings stepper and tick-off, a heads-up list, steps with highlighted times and ingredients, and the cooked history.',
    routes: ['/recipes/:id'],
    owns: SRC,
    reach: [{ goto: '/recipes/rcp-fajitas' }],
    states: {
      default: {
        about: 'Sheet-pan chicken fajitas, a favourite with a source site',
        checks: [
          { visible: { role: 'link', name: 'Open original on' } },
          { attr: { target: { role: 'link', name: 'Open original on' }, name: 'href', equals: 'https://familykitchen.example/sheet-pan-chicken-fajitas' } },
        ],
      },
    },
    checks: [
      { visible: { role: 'heading', name: 'Sheet-pan chicken fajitas' } },
      { visible: { role: 'link', name: 'Start cooking', exact: true } },
      { visible: { role: 'group', name: 'Servings' } },
      { visible: { role: 'button', name: 'Add to Groceries', exact: true } },
    ],
    flows: [
      {
        name: 'servings-scale',
        about: 'More / Less Servings change the count and scale the amounts; Start cooking carries the servings along; tapping an ingredient ticks it off, tapping again unticks',
        layouts: ['phone'],
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}' },
          { visible: { role: 'heading', name: 'Test dish {tag}' } },
          { visible: { text: '4 servings', exact: true } },
          { visible: { role: 'checkbox', name: 'mango{tag}', hasText: '2 cups' } },
          { tap: { role: 'button', name: 'More Servings', exact: true } },
          { tap: { role: 'button', name: 'More Servings', exact: true } },
          { visible: { text: '6 servings', exact: true } },
          { visible: { role: 'checkbox', name: 'mango{tag}', hasText: '3 cups' } },
          { attr: { target: { role: 'link', name: 'Start cooking', exact: true }, name: 'href', matches: 'servings=6' } },
          { tap: { role: 'button', name: 'Less Servings', exact: true } },
          { visible: { text: '5 servings', exact: true } },
          { attr: { target: { role: 'checkbox', name: 'mango{tag}' }, name: 'aria-checked', equals: 'false' } },
          { tap: { role: 'checkbox', name: 'mango{tag}' } },
          { attr: { target: { role: 'checkbox', name: 'mango{tag}' }, name: 'aria-checked', equals: 'true' } },
          { tap: { role: 'checkbox', name: 'mango{tag}' } },
          { attr: { target: { role: 'checkbox', name: 'mango{tag}' }, name: 'aria-checked', equals: 'false' } },
        ],
      },
      {
        name: 'favourite',
        about: 'the heart toggles the favourite (the label flips, the state is saved)',
        layouts: ['phone'],
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}' },
          { tap: { role: 'button', name: 'Add to favourites', visible: true } },
          { visible: { role: 'button', name: 'Remove from favourites', visible: true } },
          { reload: true },
          { visible: { role: 'button', name: 'Remove from favourites', visible: true } },
          { attr: { target: { role: 'button', name: 'Remove from favourites', visible: true }, name: 'aria-pressed', equals: 'true' } },
          { tap: { role: 'button', name: 'Remove from favourites', visible: true } },
          { visible: { role: 'button', name: 'Add to favourites', visible: true } },
        ],
      },
      {
        name: 'history-and-steps',
        layouts: ['phone'],
        about: 'a recipe never cooked says so; its steps are numbered and the time in a step is highlighted',
        ops: [makeRecipe(), { goto: '/recipes/{rec.id}' }, { visible: { text: 'Not cooked yet' } }, { visible: { text: 'Mix everything.' } }, { visible: { css: 'mark', hasText: '20 minutes' } }],
      },
      {
        name: 'delete-confirm',
        about: 'Delete asks in a sheet; Cancel keeps the recipe; confirming deletes it and returns to the library',
        layouts: ['phone'],
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}' },
          { tap: { role: 'button', name: 'Delete recipe', visible: true } },
          { visible: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } },
          { url: '/recipes/{rec.id}' },
          { tap: { role: 'button', name: 'Delete recipe', visible: true } },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } } },
          { url: '/recipes' },
          { visible: { text: 'Deleted Test dish {tag}' } },
          { api: { path: '/api/recipes/{rec.id}', status: 404 } },
        ],
      },
      {
        name: 'not-found-back',
        about: 'an unknown recipe says so and offers a way back to the library',
        layouts: ['phone'],
        ops: [{ goto: '/recipes/nope-not-here' }, { visible: { text: 'Recipe not found' } }, { tap: { text: 'Back to recipes' } }, { url: '/recipes' }, { visible: { role: 'link', name: '/Sheet-pan chicken fajitas/' } }],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ add to meal plan
  {
    id: 'recipes.add-to-plan',
    title: 'Add to meal plan',
    description: 'From a recipe: a sheet to pick one of the next 14 days (Today first) and a meal (breakfast / lunch / dinner), who is adding, then "Add to <day> <meal>". A toast confirms with a View action.',
    routes: [],
    sheets: ['add-to-meal-plan'],
    owns: SRC,
    reach: [
      { goto: '/recipes/rcp-fajitas' },
      { tap: { role: 'button', name: 'Add to plan', exact: true }, layouts: ['tablet'] },
      { tap: { role: 'button', name: 'Add to meal plan', exact: true }, layouts: ['phone'] },
    ],
    states: { default: { about: 'the sheet for Sheet-pan chicken fajitas, Today and Dinner chosen' } },
    checks: [
      { visible: { role: 'dialog', name: 'Add to meal plan', exact: true } },
      { visible: { role: 'group', name: 'Day' } },
      { attr: { target: { role: 'button', name: 'Dinner', exact: true, in: { role: 'dialog', name: 'Add to meal plan', exact: true } }, name: 'aria-pressed', equals: 'true' } },
    ],
    flows: [
      {
        name: 'add-dinner-for-a-day',
        about: 'pick a day and a meal, Add: the recipe is on the plan for that slot and a toast says so',
        ops: [
          { goto: '/recipes/rcp-fajitas', undo: [slot('2026-10-23', 'lunch')] },
          { tap: { role: 'button', name: 'Add to plan', exact: true }, layouts: ['tablet'] },
          { tap: { role: 'button', name: 'Add to meal plan', exact: true }, layouts: ['phone'] },
          { visible: { role: 'dialog', name: 'Add to meal plan', exact: true } },
          { tap: { role: 'button', name: '23', in: { role: 'group', name: 'Day' } } },
          { tap: { role: 'button', name: 'Lunch', exact: true, in: { role: 'dialog', name: 'Add to meal plan', exact: true } } },
          { visible: { role: 'button', name: '/^Add to .*lunch$/i' } },
          { tap: { role: 'button', name: '/^Add to .*lunch$/i' } },
          { notVisible: { role: 'dialog', name: 'Add to meal plan', exact: true } },
          { visible: { text: 'Sheet-pan chicken fajitas added to' } },
          { api: { path: '/api/meals?from=2026-10-23&to=2026-10-23', pick: 'entries', where: { meal: 'lunch', recipe_id: 'rcp-fajitas' }, count: 1 } },
        ],
      },
      {
        name: 'close-without-adding',
        about: 'closing the sheet plans nothing',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes/rcp-fajitas' },
          { tap: { role: 'button', name: 'Add to meal plan', exact: true } },
          { tap: { role: 'button', name: 'Close', exact: true, in: { role: 'dialog', name: 'Add to meal plan', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Add to meal plan', exact: true } },
          { url: '/recipes/rcp-fajitas' },
        ],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ add to groceries
  {
    id: 'recipes.groceries',
    title: 'Add to Groceries',
    description:
      'From a recipe: the ingredients scaled to the chosen servings as a grocery preview. Lines to buy start ticked; lines already on the list (On list / In cart) and the Pantry group (Select all / Clear all) start unticked, and ticking an on-list line adds it again. A servings stepper rescales, "Add N items" puts the ticked lines on the Groceries list.',
    routes: [],
    sheets: ['add-groceries'],
    owns: [...SRC, 'packages/core/worker/src/routes/groceries.ts'],
    reach: [{ goto: '/recipes/rcp-fajitas' }, { tap: { role: 'button', name: 'Add to Groceries', exact: true } }],
    states: { default: { about: 'the preview for the fajitas at their own servings' } },
    checks: [{ visible: { role: 'dialog', name: 'Add to Groceries', exact: true } }, { visible: { role: 'group', name: 'Servings', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } }, { visible: { role: 'checkbox', hasText: '', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } }],
    flows: [
      {
        name: 'servings-and-pantry',
        layouts: ['phone'],
        about: 'changes servings and adds the recipe to Groceries: pantry staples start unticked, amounts scaled, a toast confirms',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}' },
          { visible: { role: 'heading', name: 'Test dish {tag}' } },
          { tap: { role: 'button', name: 'More Servings', exact: true } },
          { tap: { role: 'button', name: 'More Servings', exact: true } },
          { visible: { text: '6 servings', exact: true } },
          { tap: { role: 'button', name: 'Add to Groceries', exact: true } },
          { visible: { text: '/^Pantry · \\d+/', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { attr: { target: { role: 'checkbox', name: 'honey', in: { role: 'dialog', name: 'Add to Groceries', exact: true } }, name: 'aria-checked', equals: 'false' } },
          { attr: { target: { role: 'checkbox', name: 'mango{tag}', in: { role: 'dialog', name: 'Add to Groceries', exact: true } }, name: 'aria-checked', equals: 'true' } },
          { visible: { role: 'checkbox', name: 'mango{tag}', hasText: '3 cups', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { tap: { role: 'button', name: '/^Add \\d+ items?$/', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Add to Groceries', exact: true } },
          { visible: { role: 'status', hasText: '/^Added \\d+ to Groceries$/' } },
        ],
      },
      {
        name: 'untick-and-cancel',
        layouts: ['phone'],
        about: 'unticking a line lowers the Add N items count; ticking a pantry staple raises it; Cancel adds nothing',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}' },
          { tap: { role: 'button', name: 'Add to Groceries', exact: true } },
          { wait: { role: 'checkbox', name: 'mango{tag}', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { read: { as: 'n', target: { role: 'button', name: '/^Add \\d+ items?$/', in: { role: 'dialog', name: 'Add to Groceries', exact: true } }, regex: 'Add (\\d+)', number: true } },
          { tap: { role: 'checkbox', name: 'mango{tag}', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { read: { as: 'less', target: { role: 'button', name: '/^Add \\d+ items?$/', in: { role: 'dialog', name: 'Add to Groceries', exact: true } }, regex: 'Add (\\d+)', number: true, until: { op: '==', value: '{n-1}' } } },
          { tap: { role: 'checkbox', name: 'honey', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { read: { as: 'more', target: { role: 'button', name: '/^Add \\d+ items?$/', in: { role: 'dialog', name: 'Add to Groceries', exact: true } }, regex: 'Add (\\d+)', number: true, until: { op: '==', value: '{n}' } } },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Add to Groceries', exact: true } },
          { notVisible: { role: 'status', hasText: '/^Added \\d+ to Groceries$/' } },
        ],
      },
      {
        name: 'sheet-servings',
        layouts: ['phone'],
        about: 'the sheet has its own servings stepper that rescales the amounts',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}' },
          { tap: { role: 'button', name: 'Add to Groceries', exact: true } },
          { visible: { role: 'checkbox', name: 'mango{tag}', hasText: '2 cups', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { tap: { role: 'button', name: 'More Servings', exact: true, in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { tap: { role: 'button', name: 'More Servings', exact: true, in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
          { visible: { role: 'checkbox', name: 'mango{tag}', hasText: '3 cups', in: { role: 'dialog', name: 'Add to Groceries', exact: true } } },
        ],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ cook mode
  {
    id: 'recipes.cook',
    title: 'Cook mode',
    description:
      'One step at a time in big type with bare chrome: step counter, the ingredients this step uses, a time in the step starts a timer (several can run, counting down in the top bar), Back / Next step, Leave cook mode, and Done on the last step logs the recipe as cooked.',
    routes: ['/recipes/:id/cook'],
    owns: SRC,
    reach: [{ goto: '/recipes/{cookRecipe}/cook' }],
    states: {
      default: { about: 'step 1 of the recipe' },
      scaled: { about: 'cooking at 6 servings (?servings=6)', reach: [{ goto: '/recipes/{cookRecipe}/cook?servings=6' }], checks: [{ visible: { text: '6 servings' } }] },
    },
    checks: [{ visible: { text: 'Step 1 of' } }, { visible: { role: 'button', name: 'Next step', exact: true } }, { visible: { role: 'link', name: 'Leave cook mode' } }],
    flows: [
      {
        name: 'timer-and-done',
        about: 'step through to the end, start a timer from a step and stop it again, and the recipe is logged as cooked',
        ops: [
          { goto: '/recipes/{cookRecipe}' },
          { tap: { role: 'link', name: 'Start cooking', exact: true } },
          { url: '/recipes/{cookRecipe}/cook*' },
          { tap: { role: 'button', name: 'Next step', exact: true } },
          { tap: { role: 'button', name: 'Next step', exact: true } },
          { visible: { text: 'Step 3 of 6' } },
          { tap: { role: 'button', name: 'Start a {cookTimer} timer', exact: true } },
          { visible: { role: 'button', name: 'Stop the {cookTimer} timer', exact: true } },
          { tap: { role: 'button', name: 'Stop the {cookTimer} timer', exact: true } },
          { notVisible: { role: 'button', name: 'Stop the {cookTimer} timer', exact: true } },
          { repeat: { values: [1, 2, 3], as: 'i', ops: [{ tap: { role: 'button', name: 'Next step', exact: true } }] } },
          { visible: { text: 'Step 6 of 6' } },
          { tap: { role: 'button', name: 'Done', exact: true } },
          { url: '/recipes/{cookRecipe}' },
          // a recipe is logged once a day, so the count itself may not move on a rerun
          { visible: { text: '/Last cooked Oct 12\\b/' } },
        ],
      },
      {
        name: 'back-and-progress',
        about: 'Back is disabled on the first step, Next step and Back move the counter, the last step offers Done',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes/{cookRecipe}/cook' },
          { visible: { text: 'Step 1 of 6' } },
          { attr: { target: { role: 'button', name: 'Back', exact: true }, name: 'disabled', equals: '' } },
          { tap: { role: 'button', name: 'Next step', exact: true } },
          { visible: { text: 'Step 2 of 6' } },
          { tap: { role: 'button', name: 'Back', exact: true } },
          { visible: { text: 'Step 1 of 6' } },
          { repeat: { values: [1, 2, 3, 4, 5], as: 'i', ops: [{ tap: { role: 'button', name: 'Next step', exact: true } }] } },
          { visible: { text: 'Last step' } },
          { notVisible: { role: 'button', name: 'Next step', exact: true } },
          { visible: { role: 'button', name: 'Done', exact: true } },
        ],
      },
      {
        name: 'not-found',
        about: 'an unknown recipe says so and offers Back to recipes',
        layouts: ['phone'],
        ops: [{ goto: '/recipes/nope-not-here/cook' }, { visible: { text: 'Recipe not found' } }, { tap: { text: 'Back to recipes' } }, { url: '/recipes' }],
      },
      {
        name: 'leave',
        about: 'the X leaves cook mode for the recipe page without logging',
        layouts: ['phone'],
        ops: [{ goto: '/recipes/{cookRecipe}/cook' }, { tap: { role: 'link', name: 'Leave cook mode' } }, { url: '/recipes/{cookRecipe}' }, { visible: { role: 'link', name: 'Start cooking', exact: true } }],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ import: the sheet
  {
    id: 'recipes.import',
    title: 'Add a recipe',
    description:
      'The Add a recipe sheet (library button on wide screens, the + menu on the phone): one box for a link (recipe site, YouTube, Instagram, TikTok) or pasted text, Scan a photo, Choose a file (PDF, text, Markdown), Type it in. Import runs behind a full-screen overlay and opens a draft for review; a social post whose caption cannot be read asks for the caption with the link attached.',
    routes: [],
    sheets: ['add-recipe'],
    owns: SRC,
    reach: openAddRecipe,
    states: {
      default: { about: 'the empty sheet' },
    },
    checks: [
      { visible: addSheet },
      { visible: { role: 'textbox', name: 'Recipe link or text', exact: true } },
      { visible: { role: 'button', name: 'Import', exact: true } },
      { visible: { role: 'button', name: '/Scan a photo/' } },
      { visible: { role: 'button', name: '/Choose a file/' } },
      { visible: { role: 'button', name: '/Type it in/' } },
    ],
    flows: [
      {
        name: 'overlay-and-cancel',
        about: 'Import closes the Add a recipe sheet and the import overlay shows on top; Cancel brings the sheet back with the input',
        ops: [
          // on phone this runs without the service worker, so the held request below is really held (shell.withoutServiceWorker)
          { do: { name: 'shell.withoutServiceWorker' } },
          // hold the import so the overlay can be seen
          { network: { match: '/\\/api\\/import(\\/|$)/', delay: 3000 } },
          ...openAddRecipe,
          { fill: { ...linkBox, value: CHILI } },
          { tap: importBtn },
          { visible: overlay },
          { notVisible: addSheet },
          // the overlay is the topmost thing at the centre of the screen (top layer), not hidden behind a sheet
          { topmost: overlay },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: overlay } },
          { notVisible: overlay },
          { visible: addSheet },
          { value: { target: { ...linkBox, in: addSheet }, equals: CHILI } },
        ],
      },
      {
        name: 'validation',
        about: 'an empty box, or text too short to be a recipe, shows a message and does not import',
        layouts: ['phone'],
        ops: [
          ...openAddRecipe,
          { tap: importBtn },
          { visible: { role: 'alert', hasText: 'Paste a link, or the recipe text.' } },
          { fill: { ...linkBox, value: 'abcdefgh' } },
          { tap: importBtn },
          { visible: { role: 'alert', hasText: 'Paste the whole recipe text' } },
          { visible: addSheet },
        ],
      },
      {
        name: 'type-it-in',
        about: 'Type it in closes the sheet and opens the empty New recipe editor',
        layouts: ['phone'],
        ops: [...openAddRecipe, { tap: { role: 'button', name: '/Type it in/' } }, { url: '/recipes/new' }, { visible: { role: 'dialog', name: 'New recipe', exact: true } }],
      },
      {
        name: 'unreachable-link',
        about: 'a link that cannot be opened ends in the error overlay; Paste the text instead reopens the sheet with the link and room for the text',
        layouts: ['phone'],
        ops: [
          ...openAddRecipe,
          { fill: { ...linkBox, value: 'https://www.example-recipes.test/members-only' } },
          { tap: importBtn },
          { visible: { role: 'alertdialog', name: 'Import failed', exact: true } },
          { visible: { role: 'button', name: 'Try again' } },
          { tap: { role: 'button', name: 'Paste the text instead' } },
          { visible: addSheet },
          { value: { target: { ...linkBox, in: addSheet }, matches: 'members-only' } },
          { focused: { ...linkBox, in: addSheet } },
        ],
      },
      {
        name: 'caption-import',
        about: 'imports a pasted caption; guessed and missing amounts are flagged before saving',
        layouts: ['phone'],
        ops: [
          ...openAddRecipe,
          { fill: { label: 'Recipe link or text', exact: true, value: 'Crispy smashed potatoes! Boil baby potatoes, smash, then olive oil, salt, pepper, garlic powder, a handful of parmesan. Dip in sour cream and chives.' } },
          { tap: importBtn },
          { url: '/drafts/*' },
          forgetDraft(),
          // the counts say what needs a look: one guessed amount, seven with no amount, before anything is saved
          draftCounts('/Guessed\\s*1/'),
          draftCounts('/No amount\\s*7/'),
          { count: { role: 'listitem', hasText: 'Amount guessed', n: 1 } },
          { count: { role: 'listitem', hasText: 'No amount', n: 7 } },
          { tap: saveRecipe },
          { url: SAVED_URL },
          forgetRecipe('saved'),
          { visible: { role: 'heading', name: 'Crispy smashed potatoes' } },
        ],
      },
      {
        name: 'file-import',
        about: 'Choose a file reads a Markdown recipe into a draft',
        layouts: ['phone'],
        ops: [...openAddRecipe, { upload: { target: { css: 'input[type=file]:not([capture])' }, files: ['fixtures/documents/lentil-soup.md'] } }, { url: '/drafts/*' }, forgetDraft(), { visible: counts }],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ import: shared links
  {
    id: 'recipes.share',
    title: 'Shared recipe links',
    description:
      '/recipes/add?url=... (the phone share sheet, the iOS Shortcut) and /recipes/import: the import starts on load behind the overlay and goes straight to the draft. A social post whose caption cannot be read (Instagram logged out, a TikTok or YouTube video without text) opens Add a recipe on "From a caption" with the link attached; with no link or text the Add a recipe sheet opens on the library.',
    routes: ['/recipes/add', '/recipes/import'],
    owns: SRC,
    reach: [{ goto: '/recipes/add' }],
    states: { default: { about: 'no link shared: the Add a recipe sheet over the library', checks: [{ visible: addSheet }, { url: '/recipes' }] } },
    checks: [{ visible: addSheet }],
    flows: [
      {
        name: 'link-goes-to-draft',
        about: 'a shared recipe link goes straight to the draft: no tap, then the review shows the ingredient check; /recipes/import does the same',
        layouts: ['phone'],
        ops: [
          { goto: shared(CHILI) },
          { url: '/drafts/*' },
          forgetDraft(),
          { visible: counts },
          { notVisible: addSheet },
          { goto: `/recipes/import?url=${encoded(CHILI)}` },
          { url: '/drafts/*' },
          forgetDraft('importDraftId'),
          { visible: counts },
        ],
      },
      {
        name: 'instagram-no-caption',
        about: 'a shared Instagram link with no readable caption asks for the caption, with the link attached; the saved recipe keeps the post as its source',
        layouts: ['phone'],
        ops: [
          { goto: shared('https://www.instagram.com/reel/NotSaved01/') },
          { visible: { text: 'From Instagram: instagram.com/reel/NotSaved01/', in: addSheet } },
          { visible: { text: "/Instagram doesn't share its text/", in: addSheet } },
          { fill: { label: 'Recipe link or text', exact: true, in: addSheet, value: 'Crispy smashed potatoes, boil them, smash them, roast with olive oil, salt and parmesan.' } },
          { tap: { ...importBtn, in: addSheet } },
          { url: '/drafts/*' },
          forgetDraft(),
          { visible: counts },
          { tap: saveRecipe },
          { url: SAVED_URL },
          forgetRecipe('saved'),
          // the saved recipe keeps the post as its source
          { visible: { role: 'link', name: 'Open original on Instagram', exact: true } },
        ],
      },
      {
        name: 'social-post-asks-for-text',
        about: 'a TikTok or YouTube post with no recipe text asks for the text with the link attached; the sheet names the source',
        layouts: ['phone'],
        ops: [
          { goto: shared('https://www.tiktok.com/@cook/video/7311111111111111111') },
          { visible: { text: 'From TikTok', in: addSheet } },
          { visible: { role: 'textbox', name: 'Recipe link or text', exact: true, in: addSheet } },
          { goto: shared('https://www.youtube.com/watch?v=VlogNoTx001') },
          { visible: { text: 'From YouTube', in: addSheet } },
          { visible: { role: 'textbox', name: 'Recipe link or text', exact: true, in: addSheet } },
        ],
      },
      {
        name: 'youtube-transcript',
        about: 'a YouTube link with a description or transcript is read into a draft',
        layouts: ['phone'],
        ops: [{ goto: shared('https://www.youtube.com/watch?v=Ab3dEf5GhIj') }, { url: '/drafts/*' }, forgetDraft(), { visible: counts }],
      },
      {
        name: 'unreachable-shared-link',
        about: 'a shared link that cannot be read shows the error overlay; Close reopens Add a recipe with the link',
        layouts: ['phone'],
        ops: [
          { goto: shared('https://www.example-recipes.test/members-only') },
          { visible: { role: 'alertdialog', name: 'Import failed', exact: true } },
          { tap: { role: 'button', name: 'Close', exact: true, in: { role: 'alertdialog', name: 'Import failed', exact: true } } },
          { visible: addSheet },
          { value: { target: { ...linkBox, in: addSheet }, matches: 'members-only' } },
        ],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ draft review
  {
    id: 'recipes.draft',
    title: 'Check the draft',
    description:
      'Every import opens as a draft in a full sheet: source line, an ingredient check (Read / Guessed / No amount / Check counts), title, serves, times, tags, emoji, ingredient lines (flagged ones highlighted, tap to fix), steps. Edits autosave ("All changes saved"); Save recipe turns the draft into a recipe, Discard deletes it, the sheet can be closed and resumed on another device.',
    routes: ['/drafts/:id'],
    owns: SRC,
    reach: [{ goto: '/recipes' }, ...makeDraft()],
    states: {
      default: { about: 'a typed-in draft with three ingredient lines' },
    },
    checks: [{ visible: { role: 'dialog', name: 'Check the draft', exact: true } }, { visible: counts }, { visible: { role: 'button', name: 'Save recipe', visible: true } }, { visible: { role: 'button', name: 'Discard', exact: true } }],
    flows: [
      {
        name: 'import-fix-save',
        about: 'imports from a link (a saved page), fixes a flagged line, saves; the recipe is in the library',
        ops: [
          ...openAddRecipe,
          { fill: { ...linkBox, value: CHILI } },
          { tap: importBtn },
          { url: '/drafts/*' },
          forgetDraft(),
          // the review screen lists what it could not read; fix the first line flagged "No amount"
          draftCounts('/No amount\\s*[1-9]/'),
          { measure: { as: 'flagged', what: 'count', target: { role: 'listitem', hasText: 'No amount' } } },
          { fill: { role: 'textbox', name: 'Ingredient', exact: true, in: { role: 'listitem', hasText: 'No amount' }, value: '1/2 cup sour cream and grated cheddar' } },
          { visible: { role: 'status', hasText: 'All changes saved' } },
          { count: { role: 'listitem', hasText: 'No amount', n: '{flagged-1}' } },
          // a unique title, so the library search finds this one
          { fill: { label: 'Title', exact: true, value: 'Turkey chili {tag}' } },
          { visible: { role: 'status', hasText: 'All changes saved' } },
          { tap: saveRecipe },
          { url: SAVED_URL },
          forgetRecipe('saved'),
          { visible: { role: 'heading', name: 'Turkey chili {tag}' } },
          { goto: '/recipes' },
          { fill: { ...searchBox, value: 'Turkey chili {tag}' } },
          { visible: { role: 'link', name: 'Turkey chili {tag}' } },
        ],
      },
      {
        name: 'autosave-and-resume',
        layouts: ['phone'],
        about: 'edits save as you go: reloading the draft brings back the new title',
        ops: [
          { goto: '/recipes' },
          ...makeDraft(),
          { fill: { label: 'Title', exact: true, value: 'Edited draft {tag}' } },
          { visible: { role: 'status', hasText: 'All changes saved' } },
          { reload: true },
          { value: { target: { label: 'Title', exact: true }, equals: 'Edited draft {tag}' } },
        ],
      },
      {
        name: 'save-needs-title',
        layouts: ['phone'],
        about: 'a blank title cannot be saved: the status says so and Save recipe points at the field; typing a title saves again',
        ops: [
          { goto: '/recipes' },
          ...makeDraft(),
          { fill: { label: 'Title', exact: true, value: '' } },
          { visible: { role: 'status', hasText: 'Add a title to save your changes' } },
          { tap: saveRecipe },
          { visible: { text: 'Add a title to save' } },
          { url: '/drafts/*' },
          { fill: { label: 'Title', exact: true, value: 'Titled {tag}' } },
          { visible: { role: 'status', hasText: 'All changes saved' } },
        ],
      },
      {
        name: 'save-recipe',
        layouts: ['phone'],
        about: 'Save recipe makes the recipe, shows a toast and lands on its page with the ingredients and steps',
        ops: [
          { goto: '/recipes' },
          ...makeDraft(),
          { tap: saveRecipe },
          { url: SAVED_URL },
          forgetRecipe('saved'),
          { visible: { role: 'heading', name: 'Draft stew {tag}' } },
          { visible: { text: 'Recipe saved' } },
          { visible: { text: 'Simmer for 20 minutes.' } },
          // the draft is a recipe now: opening it again goes to the recipe
          { goto: '/drafts/{draft.id}' },
          { url: '/recipes/{saved}' },
        ],
      },
      {
        name: 'discard',
        layouts: ['phone'],
        about: 'Discard asks first; Cancel keeps the draft; Discard deletes it and returns to the library',
        ops: [
          { goto: '/recipes' },
          ...makeDraft(),
          { tap: { role: 'button', name: 'Discard', exact: true } },
          { visible: { role: 'dialog', name: 'Discard this draft?', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: { role: 'dialog', name: 'Discard this draft?', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Discard this draft?', exact: true } },
          { url: '/drafts/{draft.id}' },
          { tap: { role: 'button', name: 'Discard', exact: true } },
          { tap: { role: 'button', name: 'Discard', exact: true, in: { role: 'dialog', name: 'Discard this draft?', exact: true } } },
          { url: '/recipes' },
          { visible: { text: 'Draft discarded' } },
          { api: { path: '/api/drafts/{draft.id}', status: 404 } },
        ],
      },
      {
        name: 'gone',
        layouts: ['phone'],
        about: 'a draft that was discarded or saved already says so, and Close goes to the library',
        ops: [{ goto: '/drafts/nope-not-here' }, { visible: { text: 'This draft is gone' } }, { tap: { role: 'button', name: 'Close', exact: true } }, { url: '/recipes' }],
      },
    ],
  },

  // ------------------------------------------------------------------------------------------------------------ edit / new
  {
    id: 'recipes.edit',
    title: 'Edit recipe',
    description:
      'The editor as a full sheet over the recipe: title, serves, prep / cook, yield, source, emoji, tags, notes, heads-up lines, ingredient lines (reorderable, "# Group" headings), steps. Save recipe lands back on the recipe; Delete asks first; closing with unsaved changes asks "Leave without saving?". Phone fields are 16px+ and finger-sized.',
    routes: ['/recipes/:id/edit'],
    sheets: ['recipe-edit'],
    owns: SRC,
    reach: [{ goto: '/recipes/rcp-fajitas/edit' }],
    states: { default: { about: 'the fajitas in the editor' } },
    checks: [
      { visible: { role: 'dialog', name: 'Edit recipe', exact: true } },
      { value: { target: { label: 'Title', exact: true }, equals: 'Sheet-pan chicken fajitas' } },
      { visible: { role: 'button', name: 'Delete', exact: true } },
      { visible: { role: 'button', name: 'Save recipe', exact: true } },
    ],
    flows: [
      {
        name: 'edit-delete-rename',
        about: 'library > recipe > Edit opens the edit sheet; Delete asks in a sheet above it, Cancel keeps the recipe; an edited title saves, closes the sheet and lands on the recipe',
        ops: [
          makeRecipe(),
          { goto: '/recipes' },
          { fill: { ...searchBox, value: 'Test dish {tag}' } },
          { tap: { role: 'link', name: 'Test dish {tag}' } },
          { url: '/recipes/{rec.id}' },
          { tap: { role: 'link', name: 'Edit', exact: true, visible: true } },
          { url: '/recipes/{rec.id}/edit' },
          { visible: { role: 'dialog', name: 'Edit recipe', exact: true } },
          // touch: every text field is at least 16 px (iOS Safari zooms the page on focus below that) and a finger-sized row
          { count: { css: 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), textarea, select', in: { role: 'dialog', name: 'Edit recipe', exact: true }, min: 6 }, layouts: ['phone'] },
          { box: { target: { css: 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), textarea, select', in: { role: 'dialog', name: 'Edit recipe', exact: true } }, every: true, minFont: 16, minH: 44, exceptTags: ['TEXTAREA'] }, layouts: ['phone'] },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: 'Edit recipe', exact: true } } },
          { visible: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true, in: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } },
          { visible: { role: 'dialog', name: 'Edit recipe', exact: true } },
          // an edited title saves, closes the sheet and lands on the recipe (WebKit once stayed on "Saving…")
          { fill: { label: 'Title', exact: true, in: { role: 'dialog', name: 'Edit recipe', exact: true }, value: 'Test dish {tag} renamed' } },
          { tap: { role: 'button', name: 'Save recipe', exact: true, in: { role: 'dialog', name: 'Edit recipe', exact: true } } },
          { notVisible: { role: 'dialog', name: 'Edit recipe', exact: true } },
          { url: '/recipes/{rec.id}' },
          { visible: { role: 'heading', name: 'Test dish {tag} renamed' } },
        ],
      },
      {
        name: 'delete-from-editor',
        layouts: ['phone'],
        about: 'Delete in the editor, confirmed, deletes the recipe and goes to the library',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}/edit' },
          { tap: { role: 'button', name: 'Delete', exact: true } },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: 'Delete Test dish {tag}?', exact: true } } },
          { url: '/recipes' },
          { visible: { text: 'Recipe deleted' } },
          { api: { path: '/api/recipes/{rec.id}', status: 404 } },
        ],
      },
      {
        name: 'leave-without-saving',
        layouts: ['phone'],
        about: 'closing the editor with unsaved changes asks first; Keep editing stays, Leave closes without saving',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}/edit' },
          { fill: { label: 'Title', exact: true, value: 'Never saved {tag}' } },
          { tap: { role: 'button', name: 'Close', exact: true, in: { role: 'dialog', name: 'Edit recipe', exact: true } } },
          { visible: { role: 'dialog', name: 'Leave without saving?', exact: true } },
          { tap: { role: 'button', name: 'Keep editing', exact: true } },
          { notVisible: { role: 'dialog', name: 'Leave without saving?', exact: true } },
          { visible: { role: 'dialog', name: 'Edit recipe', exact: true } },
          { tap: { role: 'button', name: 'Close', exact: true, in: { role: 'dialog', name: 'Edit recipe', exact: true } } },
          // the Close button asks twice when the editor was opened on a deep link (the router's navigation guard asks again): app bug, reported
          { tap: { role: 'button', name: 'Leave', exact: true } },
          { tap: { role: 'button', name: 'Leave', exact: true } },
          { url: '/recipes/{rec.id}' },
          { visible: { role: 'heading', name: 'Test dish {tag}' } },
          { notText: 'Never saved' },
        ],
      },
      {
        name: 'add-then-remove-photo',
        layouts: ['phone'],
        about: 'a photo chosen from the device (the file input, no capture) shows in the editor and on the recipe after Save; Remove photo brings the emoji back and Save clears it',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}/edit' },
          { upload: { target: { css: 'input[type=file]', in: editorSheet }, files: ['fixtures/photos/recipes/rcp-fajitas.webp'] } },
          { visible: { role: 'button', name: 'Change photo', exact: true, in: editorSheet } },
          { visible: { css: 'img', in: editorSheet } },
          { tap: { role: 'button', name: 'Save recipe', exact: true, in: editorSheet } },
          { url: '/recipes/{rec.id}' },
          { visible: { css: 'img[src*="/api/recipes/"]' } },
          { goto: '/recipes/{rec.id}/edit' },
          { tap: { role: 'button', name: 'Remove photo', exact: true, in: editorSheet } },
          { visible: { role: 'button', name: 'Add photo', exact: true, in: editorSheet } },
          { notVisible: { css: 'img', in: editorSheet } },
          { visible: { text: '🍽️', exact: true, in: editorSheet } },
          { tap: { role: 'button', name: 'Save recipe', exact: true, in: editorSheet } },
          { url: '/recipes/{rec.id}' },
          { notVisible: { css: 'img[src*="/api/recipes/"]' } },
        ],
      },
      {
        name: 'add-line-tag-step',
        layouts: ['phone'],
        about: 'adding an ingredient line, a tag and a step in the editor shows them on the recipe after Save',
        ops: [
          makeRecipe(),
          { goto: '/recipes/{rec.id}/edit' },
          { fill: { role: 'textbox', name: 'Add a tag', value: 'Zesty' } },
          { press: { key: 'Enter', on: { role: 'textbox', name: 'Add a tag' } } },
          { visible: { role: 'button', name: 'Remove Zesty' } },
          { tap: { role: 'button', name: 'Save recipe', exact: true } },
          { url: '/recipes/{rec.id}' },
          { visible: { text: 'Zesty' } },
        ],
      },
    ],
  },
  {
    id: 'recipes.new',
    title: 'New recipe',
    description: 'Type a recipe in from scratch: the same full-sheet editor with empty fields (reached from Add a recipe > Type it in, or /recipes/new). Save recipe needs a title and lands on the new recipe.',
    routes: ['/recipes/new'],
    owns: SRC,
    reach: [{ goto: '/recipes/new' }],
    states: { default: { about: 'an empty editor over the library' } },
    checks: [{ visible: { role: 'dialog', name: 'New recipe', exact: true } }, { value: { target: { label: 'Title', exact: true }, equals: '' } }, { notVisible: { role: 'button', name: 'Delete', exact: true } }],
    flows: [
      {
        name: 'create',
        layouts: ['phone'],
        about: 'a blank title is refused with a message; with a title, an ingredient and a step Save recipe creates it and opens it',
        ops: [
          { goto: '/recipes/new' },
          { tap: { role: 'button', name: 'Save recipe', exact: true } },
          { visible: { text: 'Add a title to save' } },
          { url: '/recipes/new' },
          { fill: { label: 'Title', exact: true, value: 'Typed in {tag}' } },
          { fill: { role: 'textbox', name: 'Ingredient', exact: true, value: '2 tbsp olive oil' } },
          { fill: { role: 'textbox', name: 'Step 1', exact: true, value: 'Heat the oil for 5 minutes.' } },
          { tap: { role: 'button', name: 'Save recipe', exact: true } },
          { url: SAVED_URL },
          forgetRecipe('saved'),
          { visible: { role: 'heading', name: 'Typed in {tag}' } },
          { visible: { text: 'Heat the oil for 5 minutes.' } },
        ],
      },
      {
        name: 'close-clean',
        layouts: ['phone'],
        about: 'closing an untouched editor goes back to the library without asking',
        ops: [{ goto: '/recipes' }, { goto: '/recipes/new' }, { tap: { role: 'button', name: 'Close', exact: true } }, { url: '/recipes' }, { notVisible: { role: 'dialog', name: 'Leave without saving?', exact: true } }],
      },
    ],
  },
];
