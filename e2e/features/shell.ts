import type { Check, Feature, Flow, Op } from 'featuremap';

const SHELL_SRC = ['packages/core/web/src/shell/**', 'packages/core/web/src/screens/shell/**', 'packages/core/web/src/layout.ts', 'packages/core/web/src/net.ts', 'e2e/features/shell.ts', 'e2e/actions/shell.ts'];
const main = { role: 'navigation', name: 'Main' } as const;
const addBtn = { role: 'button', name: 'Add', exact: true } as const;
const addDialog = { role: 'dialog', name: 'Add', exact: true } as const;
const couldntLoad: Check = { notText: '/couldn.t load/i' };

/** Opens the + menu (rail Add button / tab bar centre button). */
const openAdd: Op[] = [{ tap: addBtn }, { visible: addDialog }];

/** Each section's own control, once it has loaded. */
const READY: Record<string, Check[]> = {
  Today: [{ visible: { role: 'heading', name: 'Today' } }],
  Calendar: [{ visible: { role: 'group', name: 'Calendar view' }, layouts: ['tablet'] }, { visible: { role: 'button', name: '/^Calendar view:/' }, layouts: ['phone'] }],
  Chores: [{ visible: { role: 'link', name: 'Rewards', exact: true } }],
  Lists: [{ visible: { role: 'navigation', name: 'Lists' }, layouts: ['tablet'] }, { visible: { role: 'navigation', name: 'Lists' }, layouts: ['phone'] }],
  Meals: [{ visible: { role: 'button', name: 'Today', exact: true }, layouts: ['tablet'] }, { visible: { role: 'button', name: 'Shop for the week', exact: true }, layouts: ['phone'] }],
  Recipes: [{ visible: { role: 'searchbox', name: 'Search recipes' } }],
  Photos: [{ visible: { role: 'button', name: 'New album', exact: true } }],
};
/** Phone tab bar sections; the others are reached through the Menu screen. */
const TABS = ['Today', 'Calendar', 'Meals', 'Lists'];

/** Navigate to a section from the tab bar or rail (phone: through Menu for the sections that are not tabs), as a person would. */
function go(section: string): Op[] {
  const link = { role: 'link', name: section, exact: true } as const;
  const railLink = section === 'Today' ? ({ role: 'link', name: 'Mantle home', exact: true } as const) : link;
  const viaRail: Op = { tap: { ...railLink, in: main }, layouts: ['tablet'] };
  return TABS.includes(section)
    ? [viaRail, { tap: { ...link, in: main }, layouts: ['phone'] }]
    : [viaRail, { tap: { role: 'link', name: 'Menu', exact: true }, layouts: ['phone'] }, { tap: link, layouts: ['phone'] }];
}

/**
 * The tiles only this area reaches through the + menu. Event, Chore, Recipe, Photos and Drawing are opened from the + menu on phones by
 * their own areas (calendar, chores, recipes, photos, draw), and wide screens have their own buttons, so they are not repeated here.
 * Note is reached the same way by notes on phones. List item on phones is the list's own test; wide screens route to the list's add field.
 */
const TILES: Array<{ tile: string; name: string; outcome: Op[]; layouts: string[] }> = [
  { tile: '/^Plan a meal/', name: 'meal', outcome: [{ visible: { role: 'dialog', name: '/^Add to /' } }, { press: 'Escape' }, { notVisible: { role: 'dialog', name: '/^Add to /' } }], layouts: ['phone'] },
  { tile: '/^List item/', name: 'list item', outcome: [{ url: '/lists/groceries?add=1' }], layouts: ['tablet'] },
];

/** The tiles' innerText (title, then hint), in the order the + menu shows them: from Calendar (Event first), from Recipes (Recipe first). */
const TILE_NAMES = '^(Event|Chore|List item|Plan a meal|Recipe|Photos|Note|Drawing)';
const TILE_ORDER_CALENDAR = [
  'Event\nTo the family calendar',
  'Chore or routine\nFor someone, or anyone',
  'List item\nGroceries or any list',
  'Plan a meal\nRecipe, note, leftovers or eat out',
  'Recipe\nLink, caption, photo, typed',
  'Photos\nUpload to an album',
  'Note\nShared with the family',
  'Drawing\nDraw, then save it',
];
const TILE_ORDER_RECIPES = [
  'Recipe\nLink, caption, photo, typed',
  'Event\nTo the family calendar',
  'Chore or routine\nFor someone, or anyone',
  'List item\nGroceries or any list',
  'Plan a meal\nRecipe, note, leftovers or eat out',
  'Photos\nUpload to an album',
  'Note\nShared with the family',
  'Drawing\nDraw, then save it',
];

const tileFlow = (t: (typeof TILES)[number]): Flow => ({
  name: `${t.name} tile`,
  layouts: t.layouts,
  ops: [{ goto: '/' }, ...openAdd, { tap: { role: 'button', name: t.tile } }, ...t.outcome],
});

const LAYOUT_ROUTES = ['/', '/calendar/week', '/calendar/day', '/calendar/month', '/chores', '/rewards', '/lists', '/meals', '/recipes', '/photos', '/weather', '/settings', '/settings/sync', '/settings/meals/pantry', '/notes', '/draw/gallery', '/menu'];

/** The signed-in household answers as a demo would (the shell.demo action). Flows do not run `reach`, so each starts with this. */
const asDemo: Op[] = [{ goto: '/' }, { do: { name: 'shell.withoutServiceWorker' } }, { do: { name: 'shell.demo' } }];

export const shell: Feature[] = [
  {
    id: 'shell',
    title: 'App shell',
    description:
      'The chrome around every screen: a nav rail on wide screens, a floating tab bar plus the Menu screen on phones, a top bar per screen, the + Add menu, the offline pill, and the page layout rules (the document scrolls, nothing scrolls sideways).',
    routes: [],
    owns: SHELL_SRC,
    reach: [{ goto: '/' }],
    states: { default: { about: 'signed in on Today' }, frame: { about: 'the wall frame has the same chrome as a tablet', session: 'frame', layouts: ['tablet'] } },
    // one top bar (the banner landmark: a section's own <header>, as on Today's Later card, is not one)
    checks: [{ visible: { role: 'navigation', name: 'Main' } }, { visible: { css: '#main' } }, { count: { role: 'banner', n: 1 } }, couldntLoad],
    flows: [
      {
        name: 'every section is reachable',
        about: 'Today, Calendar, Chores, Lists, Meals, Recipes and Photos open from the tab bar / rail (phone: Chores, Recipes and Photos through the Menu) and load without an error',
        ops: [
          { goto: '/' },
          ...['Today', 'Calendar', 'Chores', 'Lists', 'Meals', 'Recipes', 'Photos'].flatMap((s): Op[] => [...go(s), ...READY[s]!, couldntLoad]),
        ],
      },
      {
        name: 'the current section is highlighted',
        about: 'the nav item of the open section carries aria-current; on phones Recipes keeps the Meals tab lit',
        ops: [
          { goto: '/calendar/week' },
          { attr: { target: { role: 'link', name: 'Calendar', exact: true, in: main }, name: 'aria-current', equals: 'page' } },
          { goto: '/recipes' },
          { attr: { target: { role: 'link', name: 'Meals', exact: true, in: main }, name: 'aria-current', equals: 'page' }, layouts: ['phone'] },
          { attr: { target: { role: 'link', name: 'Recipes', exact: true, in: main }, name: 'aria-current', equals: 'page' }, layouts: ['tablet'] },
          { goto: '/' },
          { attr: { target: { role: 'link', name: 'Today', exact: true, in: main }, name: 'aria-current', equals: 'page' }, layouts: ['phone'] },
          { attr: { target: { role: 'link', name: 'Mantle home', exact: true, in: main }, name: 'aria-current', equals: 'page' }, layouts: ['tablet'] },
        ],
      },
      {
        name: 'the offline pill',
        about:
          'losing the connection shows "You’re offline" (a status pill that takes no taps); coming back removes it. The app learns of either from a server answer (net.ts), so each step opens another section to make one.',
        ops: [
          { goto: '/' },
          { notVisible: { role: 'status', hasText: 'offline' } },
          { offline: true },
          ...go('Calendar'),
          { visible: { role: 'status', hasText: 'offline' } },
          { text: 'Changes can’t be saved' },
          { offline: false },
          ...go('Today'),
          { notVisible: { role: 'status', hasText: 'offline' } },
        ],
      },
    ],
  },
  {
    id: 'shell.demo',
    title: 'Demo bar',
    description:
      'A demo household (made by a host; none exists here, so the flows answer /api/auth/me as one would) has a slim bar above every screen: "This is a demo. It’s deleted after a day." and the host’s link. Settings leaves out what a demo cannot do.',
    routes: [],
    owns: ['packages/core/web/src/shell/DemoBar.tsx', 'packages/core/web/src/shell/shell.module.css', 'packages/core/web/src/screens/settings/pages.ts', 'packages/core/worker/src/demo/**'],
    reach: [...asDemo, { goto: '/' }],
    states: { default: { about: 'a demo household, on Today' } },
    checks: [{ visible: { role: 'complementary', name: 'Demo' } }, { text: 'This is a demo. It’s deleted after a day.' }, { visible: { role: 'link', name: 'Make your own' } }],
    flows: [
      {
        name: 'the bar covers nothing and stays on every screen',
        ops: [
          ...asDemo,
          ...['/', '/calendar/week', '/lists', '/meals', '/draw/gallery'].flatMap((route): Op[] => [
            { goto: route },
            { visible: { role: 'complementary', name: 'Demo' } },
            { do: { name: 'shell.demoBar' } },
            { do: { name: 'shell.layoutShape', args: { route } } },
          ]),
        ],
      },
      {
        name: 'settings leave out what a demo cannot do',
        ops: [
          ...asDemo,
          { goto: '/settings/devices' },
          { visible: { role: 'complementary', name: 'Demo' } },
          { text: 'Also signed in' },
          { notVisible: { role: 'link', name: '/Pair a frame or tablet/' } },
          { notVisible: { role: 'link', name: '/^Notifications/' } },
          { notVisible: { role: 'link', name: '/^Connected apps/' } },
          { goto: '/settings/notifications' },
          { url: '/settings' },
        ],
      },
    ],
  },
  {
    id: 'shell.rail',
    title: 'Navigation rail',
    description: 'Wide screens: a fixed left rail with the Mantle monogram linking to Today, every other section (Calendar, Lists, Meals, Chores, Recipes, Photos, Notes, Draw, ordered and hidden as in Settings > Navigation), then Add, Settings and Sleep at the bottom; the open section is highlighted.',
    routes: [],
    layouts: ['tablet'],
    owns: ['packages/core/web/src/shell/Rail.tsx', 'packages/core/web/src/shell/nav.ts', 'packages/core/web/src/shell/shell.module.css'],
    reach: [{ goto: '/' }],
    states: { default: {} },
    checks: [{ count: { role: 'link', in: main, min: 11 } }],
    flows: [
      {
        name: 'rail lists every section in order and stays fixed',
        about: 'the rail is in the order above and fixed; the top bar sticks',
        ops: [
          { goto: '/' },
          { order: { target: { role: 'link', in: main }, filter: '^(Calendar|Chores|Lists|Meals|Recipes|Photos|Notes|Draw|Settings|Sleep)$', equals: ['Calendar', 'Lists', 'Meals', 'Chores', 'Recipes', 'Photos', 'Notes', 'Draw', 'Settings', 'Sleep'] } },
          { goto: '/recipes' },
          { wait: { role: 'searchbox', name: 'Search recipes' } },
          { style: { target: { css: 'nav[aria-label="Main"]' }, prop: 'position', equals: 'fixed' } },
          { style: { target: { role: 'banner' }, prop: 'position', equals: 'sticky' } },
        ],
      },
      {
        name: 'rail items navigate',
        ops: [
          { goto: '/' },
          { tap: { role: 'link', name: 'Notes', exact: true, in: main } },
          { url: '/notes' },
          { attr: { target: { role: 'link', name: 'Notes', exact: true, in: main }, name: 'aria-current', equals: 'page' } },
          { tap: { role: 'link', name: 'Draw', exact: true, in: main } },
          { url: '/draw/gallery' },
          { tap: { role: 'link', name: 'Settings', exact: true, in: main } },
          { url: '/settings' },
          { attr: { target: { role: 'link', name: 'Settings', exact: true, in: main }, name: 'aria-current', equals: 'page' } },
          { tap: { role: 'link', name: 'Mantle home', exact: true, in: main } },
          { url: '/' },
          { attr: { target: { role: 'link', name: 'Mantle home', exact: true, in: main }, name: 'aria-current', equals: 'page' } },
        ],
      },
    ],
  },
  {
    id: 'shell.tabbar',
    title: 'Tab bar',
    description: 'Phone: a floating bar fixed above the bottom edge with Today, Calendar, a raised Add button, Meals and Lists. Recipes keeps Meals lit. It slides away while the keyboard is up.',
    routes: [],
    layouts: ['phone'],
    owns: ['packages/core/web/src/shell/TabBar.tsx', 'packages/core/web/src/shell/keyboard.ts', 'packages/core/web/src/shell/shell.module.css'],
    reach: [{ goto: '/' }],
    states: { default: {} },
    checks: [{ count: { css: '[data-tabbar] a', n: 4 } }],
    flows: [
      {
        name: 'tabs navigate',
        ops: [
          { goto: '/' },
          { tap: { role: 'link', name: 'Lists', exact: true, in: main } },
          { url: '/lists' },
          { tap: { role: 'link', name: 'Meals', exact: true, in: main } },
          { url: '/meals' },
          { tap: { role: 'link', name: 'Calendar', exact: true, in: main } },
          { url: '/calendar*' },
          { tap: { role: 'link', name: 'Today', exact: true, in: main } },
          { url: '/' },
        ],
      },
      {
        name: 'tab bar is fixed to the bottom while the page scrolls',
        about: 'It floats its --tabbar-off above the bottom edge.',
        ops: [
          { goto: '/recipes' },
          { wait: { role: 'searchbox', name: 'Search recipes' } },
          { scroll: { to: 600 } },
          { sleep: 300 },
          { do: { name: 'shell.tabbarFloating' } },
          { inViewport: { role: 'link', name: 'Lists' } },
        ],
      },
    ],
  },
  {
    id: 'shell.menu',
    title: 'Menu screen',
    description: 'Phone Menu (top-left button, /menu): who this device is, links to the sections that are not tabs (Chores, Recipes, Photos, Notes, Draw, ordered and hidden as in Settings > Navigation, then Weather), Settings and Devices, and Sign out. Back returns to Today.',
    routes: ['/menu'],
    layouts: ['phone'],
    owns: ['packages/core/web/src/screens/shell/**', 'packages/core/web/src/signout.ts'],
    reach: [{ goto: '/menu' }],
    states: { default: { about: 'the card names the signed-in member and device', checks: [{ text: 'Morgan' }, { text: 'Signed in' }] } },
    checks: [{ count: { role: 'link', in: { role: 'main' }, min: 8 } }, { visible: { role: 'button', name: 'Sign out' } }],
    flows: [
      {
        name: 'menu opens from the top bar and goes back',
        ops: [
          { goto: '/' },
          { tap: { role: 'link', name: 'Menu', exact: true } },
          { url: '/menu' },
          { visible: { role: 'heading', name: 'Menu' } },
          { tap: { role: 'link', name: 'Back', exact: true } },
          { url: '/' },
        ],
      },
      {
        name: 'menu items open their screens',
        about: 'Recipes, Chores, Photos, Notes, Draw, Weather, Settings and Devices each navigate',
        ops: [
          ...(
            [
              ['Recipes', '/recipes'],
              ['Chores', '/chores'],
              ['Photos', '/photos'],
              ['Notes', '/notes'],
              ['Draw', '/draw/gallery'],
              ['Weather', '/weather'],
              ['Settings', '/settings'],
              ['Devices', '/settings/devices'],
            ] as const
          ).flatMap(([name, url]): Op[] => [{ goto: '/menu' }, { tap: { role: 'link', name, in: { role: 'main' } } }, { url }]),
        ],
      },
    ],
  },
  {
    id: 'shell.topbar',
    title: 'Top bar',
    description:
      'The header of every screen. Wide: title, the screen\'s actions, a weather chip (not on Today) and the clock. Phone: Menu or Back button, title, up to two trailing icon buttons (the weather chip on Today), collapsing on scroll down and returning on scroll up.',
    routes: [],
    owns: ['packages/core/web/src/shell/TopBar.tsx', 'packages/core/web/src/shell/header.ts', 'packages/core/web/src/shell/format.ts'],
    reach: [{ goto: '/calendar/week' }],
    states: { default: {} },
    checks: [{ count: { css: 'header h1', n: 1 } }],
    flows: [
      {
        name: 'weather chip opens the forecast; the clock shows the app time',
        about: 'wide: the chip with the temperature and high/low sits in the top bar on every screen but Today (Today has the weather card and no chip); the clock is the app time',
        layouts: ['tablet'],
        ops: [
          { goto: '/calendar/week' },
          { visible: { css: 'header' } },
          { text: '/3:20\\s*PM/' },
          { visible: { role: 'link', name: '/^Weather: /' } },
          { text: '/H \\d+ · L \\d+/' },
          { tap: { role: 'link', name: '/^Weather: /' } },
          { url: '/weather' },
          { goto: '/' },
          { count: { role: 'link', name: '/^Weather: /', n: 0 } },
          { visible: { css: 'header' } },
        ],
      },
      {
        name: 'bar collapses on scroll and returns',
        about: 'phone: scrolling down past the bar hides the title (data-collapsed); scrolling back to the top shows it',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes' },
          { wait: { role: 'searchbox', name: 'Search recipes' } },
          { sleep: 700 },
          { count: { css: 'header[data-collapsed]', n: 0 } },
          { scroll: { to: 600 } },
          { count: { css: 'header[data-collapsed]', n: 1 } },
          { scroll: { to: 'top' } },
          { count: { css: 'header[data-collapsed]', n: 0 } },
        ],
      },
    ],
  },
  {
    id: 'shell.control-row',
    title: 'Phone control row',
    description:
      'Phone screens put ONE control row under the top bar: a menu chip (value + chevron, opens a radio menu), optionally a dismissible summary chip for an active filter, and compact controls at the end (Today chip, prev/next). It never wraps or scrolls sideways. Filters sit behind a top-bar icon in a filter sheet.',
    routes: [],
    layouts: ['phone'],
    owns: ['packages/core/web/src/shell/ControlRow.tsx', 'packages/core/web/src/shell/ControlRow.module.css'],
    reach: [{ goto: '/calendar/week' }],
    states: { default: {} },
    checks: [{ visible: { role: 'button', name: '/^Calendar view:/' } }],
    flows: [
      {
        name: 'menu chip opens a radio menu and picks',
        about: 'the Calendar view chip shows the current value, opens a menu of radio items, Escape closes, picking Day changes the screen and the chip',
        ops: [
          { goto: '/calendar/week' },
          { attr: { target: { role: 'button', name: '/^Calendar view:/' }, name: 'aria-haspopup', equals: 'menu' } },
          { tap: { role: 'button', name: '/^Calendar view:/' } },
          { visible: { role: 'menu', name: 'Calendar view' } },
          { count: { role: 'menuitemradio', min: 3 } },
          { press: 'Escape' },
          { notVisible: { role: 'menu', name: 'Calendar view' } },
          { tap: { role: 'button', name: '/^Calendar view:/' } },
          { tap: { role: 'menuitemradio', name: 'Day' } },
          { url: '/calendar/day*' },
          { visible: { role: 'button', name: 'Calendar view: Day' } },
        ],
      },
      {
        name: 'the row never scrolls sideways',
        ops: [
          { goto: '/calendar/week' },
          { measure: { as: 'sw', what: 'scrollWidth' } },
          { measure: { as: 'cw', what: 'clientWidth' } },
          { compare: { a: '{sw}', op: '<=', b: '{cw+1}' } },
        ],
      },
    ],
  },
  {
    id: 'shell.add-menu',
    title: 'Add menu',
    description:
      'The + menu (rail Add button, tab bar centre button): tiles for Event, Chore or routine, List item, Plan a meal, Recipe, Photos, Note and Drawing. The current screen\'s tile is listed first (TILE_FOR_NAV) and the sheets open pre-filled from where you are. Event/Chore/Meal/Recipe/Photos open their sheet, List item is a sheet on phones and the list\'s add field on wide screens, Note creates a note and opens it, Drawing opens /draw; on the wall frame Photos shows a QR code instead.',
    routes: [],
    sheets: ['add-menu'],
    owns: ['packages/core/web/src/shell/AddMenu.tsx', 'packages/core/web/src/shell/addMenuState.ts'],
    reach: [{ goto: '/' }, { tap: addBtn }, { wait: addDialog }],
    states: { default: { about: 'opened from Today: tiles in their default order' } },
    // the eight tiles only (the sheet's own Close button is a button too)
    checks: [{ count: { role: 'button', in: addDialog, name: '/^(Event|Chore or routine|List item|Plan a meal|Recipe|Photos|Note|Drawing)/', n: 8 } }],
    flows: [
      ...TILES.map(tileFlow),
      {
        name: 'event, chore, recipe, photos and meal tiles open their sheets',
        about: 'each tile from the + menu opens its sheet (Escape closes it), on phones and wide screens; the list-item tile has its own flows',
        ops: [
          ...(
            [
              ['/^Event/', 'New event'],
              ['/^Chore or routine/', 'New'],
              ['/^Plan a meal/', '/^Add to /'],
              ['/^Recipe/', 'Add a recipe'],
              ['/^Photos/', 'Add photos'],
            ] as const
          ).flatMap(([tile, dialog]): Op[] => [
            { goto: '/' },
            ...openAdd,
            { tap: { role: 'button', name: tile } },
            { visible: { role: 'dialog', name: dialog, exact: true } },
            { press: 'Escape' },
            { notVisible: { role: 'dialog', name: dialog, exact: true } },
          ]),
        ],
      },
      {
        name: 'current screen first',
        about: 'from Calendar the Event tile is first; from Recipes the Recipe tile; the rest keep their order',
        layouts: ['phone'],
        ops: [
          { goto: '/calendar/week' },
          ...openAdd,
          { order: { target: { role: 'button', in: addDialog }, filter: TILE_NAMES, equals: TILE_ORDER_CALENDAR } },
          { press: 'Escape' },
          { notVisible: addDialog },
          { goto: '/recipes' },
          ...openAdd,
          { order: { target: { role: 'button', in: addDialog }, filter: TILE_NAMES, equals: TILE_ORDER_RECIPES } },
        ],
      },
      {
        name: 'frame: photos tile shows a QR code',
        session: 'frame',
        layouts: ['tablet'],
        ops: [{ goto: '/' }, ...openAdd, { text: 'Scan a QR code with your phone' }, { tap: { role: 'button', name: '/^Photos/' } }, { visible: { role: 'dialog', name: 'Add photos', exact: true } }, { visible: { role: 'img', name: '/QR code/' } }],
      },
      {
        name: 'sheet locks the document scroll without losing position',
        about: 'Opening the menu hides the document overflow; closing restores it at the same scroll position.',
        layouts: ['phone'],
        ops: [
          { goto: '/recipes' },
          { wait: { role: 'searchbox', name: 'Search recipes' } },
          { count: { css: '.fd-skel, [aria-busy="true"]', n: 0 } },
          { measure: { as: 'room', what: 'scrollMax' } },
          { compare: { a: '{room}', op: '>', b: 0 } },
          { scroll: { to: 600 } },
          { measure: { as: 'before', what: 'scrollY', until: { op: '>', value: 0 } } },
          ...openAdd,
          { style: { target: { css: 'html' }, prop: 'overflow', equals: 'hidden' } },
          { press: 'Escape' },
          { notVisible: addDialog },
          { style: { target: { css: 'html' }, prop: 'overflow', matches: '^(?!hidden$)' } },
          { measure: { as: 'after', what: 'scrollY' } },
          { compare: { a: '{after}', op: '==', b: '{before}' } },
        ],
      },
    ],
  },
  {
    id: 'shell.layout',
    title: 'Page layout rules',
    description:
      'Every screen lays out the same way: the document scrolls (main is never its own scroller), nothing scrolls sideways, and on wide screens a screen that opts into fill mode fills the viewport below the top bar and scrolls inside its own panes.',
    routes: [],
    owns: ['packages/core/web/src/shell/Shell.tsx', 'packages/core/web/src/shell/shell.module.css', 'packages/core/web/src/global.css'],
    reach: [{ goto: '/' }],
    states: { default: {} },
    // no overflow check here: Today is a fill page on wide screens (its main scrolls inside its panes), so the per-route flow below decides
    checks: [{ visible: { css: '#main' } }],
    flows: [
      {
        name: 'every main route lays out without an inner page scroller or sideways scrolling',
        timeout: 120_000,
        ops: [
          {
            repeat: {
              values: LAYOUT_ROUTES,
              as: 'route',
              ops: [{ goto: '{route}' }, { visible: { css: '#main' } }, couldntLoad, { do: { name: 'shell.layoutShape', args: { route: '{route}' } } }],
            },
          },
        ],
      },
    ],
  },
];
