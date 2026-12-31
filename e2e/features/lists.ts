import type { Check, Feature, Flow, Op, Target } from 'featuremap';

const SRC = ['packages/core/web/src/screens/lists/**', 'packages/core/worker/src/routes/lists.ts', 'packages/core/worker/src/lists/**', 'e2e/features/lists.ts', 'e2e/actions/lists.ts'];
const phone = ['phone'];
const wide = ['tablet'];

// ---------------------------------------------------------------------------------------------------- shared targets and ops

const heading = (name: string): Target => ({ role: 'heading', name: `/^${name}/` });
const checkbox = (name: string): Target => ({ role: 'checkbox', name, exact: true });
const titleButton = (name: string): Target => ({ role: 'button', name, exact: true });
const row = (name: string): Target => ({ css: 'li[data-item]', has: checkbox(name) });
/** a row's drag handle: the only place a drag starts */
const grip = (name: string): Target => ({ css: '[data-grip]', in: row(name) });
const notSaved = (title: string): Target => ({ role: 'button', name: `/^${title} Not saved/` });
/** wide: the sidebar; phone: the chip row under the top bar. Same name, same links, `aria-current` on the open list. */
const sidebar: Target = { role: 'navigation', name: 'Lists', exact: true };
const sheet: Target = { role: 'dialog', name: 'Lists', exact: true };
/** the ticked rows fold behind their heading ("Done · N", or "In the cart · N" on a shopping list): open it, only where it is folded */
const openTicked: Op = { tap: { role: 'button', name: '/^(Done|In the cart) · \\d+$/' } };
/** a list's (or Starred's) link in the sidebar / chip row */
const navLink = (name: string): Target => ({ role: 'link', name, in: sidebar });
/** wide: the sidebar's links; phone: the Lists sheet's */
const listLinks = (layout: 'phone' | 'tablet'): Target => ({ role: 'link', in: layout === 'phone' ? sheet : sidebar });
const listLink = (name: string, layout: 'phone' | 'tablet'): Target => ({ role: 'link', name, in: layout === 'phone' ? sheet : sidebar });
const ids = (...x: string[]) => x;
const SEEDED = ids('groceries', 'costco', 'hardware', 'weekend', 'gifts', 'packing');

/** this list is the open one: wide has its heading, the phone its chip marked as the current page */
const onList = (name: string): Check[] => [
  { visible: heading(name), layouts: wide },
  { attr: { target: navLink(`/^${name}/`), name: 'aria-current', equals: 'page' }, layouts: phone },
];
/** the pencil: "Edit list" in the phone's top bar, "Edit {name}" beside the title on wide */
const editButton = (name: string): Target => ({ role: 'button', name: `/^Edit (list|${name})$/` });

/** phone: the last chip ("All lists") opens the Lists sheet */
const openSheet = (_list: string): Op[] => [
  { tap: { role: 'button', name: 'All lists', exact: true }, layouts: phone },
  { wait: sheet, layouts: phone },
];

/** go to another list: its link in the sidebar (wide) or its chip (phone) */
const switchTo = (list: string, _from: string): Op[] => [{ tap: navLink(`/${list}/`) }];

/** the inline field that adds items to a shopping list (the first row of the open list) */
const inlineField = (list: string): Target => ({ label: `Add an item to ${list}`, exact: true });
/** the Add item sheet's field (phone, from the tab bar's +) */
const sheetField = (list: string): Target => ({ role: 'textbox', name: 'Item', in: { role: 'dialog', name: `Add to ${list}` } });

/** phone: + then the List item tile opens the sheet */
const openAdder = (list: string): Op[] => [
  { tap: { role: 'button', name: 'Add', exact: true }, layouts: phone },
  { tap: { role: 'button', name: '/^List item/' }, layouts: phone },
  { wait: { role: 'dialog', name: `Add to ${list}` }, layouts: phone },
];
const doneAdding = (list: string): Op[] => [
  { tap: { role: 'button', name: 'Done', in: { role: 'dialog', name: `Add to ${list}` } }, layouts: phone },
  { notVisible: { role: 'dialog', name: `Add to ${list}` }, layouts: phone },
];
/** type a title into the list's own add field and press Enter */
const addItem = (list: string, title: string): Op[] => [{ fill: { ...inlineField(list), value: title } }, { press: { key: 'Enter', on: inlineField(list) } }];
/** the same through the Add item sheet (phone) or the list's own field (wide) */
const addViaSheet = (list: string, title: string): Op[] => [
  { fill: { ...sheetField(list), value: title }, layouts: phone },
  { fill: { ...inlineField(list), value: title }, layouts: wide },
  { press: { key: 'Enter', on: sheetField(list) }, layouts: phone },
  { press: { key: 'Enter', on: inlineField(list) }, layouts: wide },
];
const fieldEmpty = (list: string): Op[] => [{ value: { target: inlineField(list), equals: '' } }];

/** a fresh list with items (default A to E), open on its page; deleted when the flow ends */
const fresh = (name: string, titles: Array<string | number> = ['A', 'B', 'C', 'D', 'E'], kind = 'shopping'): Op[] => [
  { api: { method: 'POST', path: '/api/lists', body: { title: name, kind }, as: 'list' }, undo: [{ api: { method: 'DELETE', path: '/api/lists/{list.id}' } }] },
  ...(titles.length ? [{ repeat: { values: [...titles].reverse(), as: 't', ops: [{ api: { method: 'POST', path: '/api/lists/{list.id}/items', body: { title: '{t}' } } }] } } as Op] : []),
  { goto: '/lists/{list.id}' },
  ...onList(name),
];
const AE = (...order: string[]): Op => ({ order: { target: { role: 'checkbox' }, attr: 'aria-label', filter: '^[A-E]$', equals: order } });
const itemApi = (list: string, title: string, count: number): Op => ({ api: { path: `/api/lists/${list}`, pick: 'items', where: { title }, count } });

// ----------------------------------------------------------------------------------------------------------- to-do lists

export const taskSheet: Target = { role: 'dialog', name: 'Task', exact: true };
/** the docked task pane (1000 px and up: the wall frame / tablet profile): an <aside> named Task */
/** a shopping list's right column on wide: Buy again, In the cart */
const cartColumn: Target = { role: 'complementary', name: 'Buy again and in the cart', exact: true };
export const taskPane: Target = { role: 'complementary', name: 'Task', exact: true };
const addTaskSheet: Target = { role: 'dialog', name: 'New task', exact: true };
/** the row titles of the open list, top to bottom (the span that edits in place) */
const titles = (...order: string[]): Op => ({ order: { target: { css: 'li[data-item] [data-title]' }, equals: order } });
const dateInput = (within: Target): Target => ({ css: 'input[type="date"]', in: within });
/** "Open {title}" on a to-do row opens the task (the sheet, or the pane on wide) */
export const openTask = (title: string, at: Target = taskSheet): Op[] => [{ tap: { role: 'button', name: `Open ${title}`, exact: true } }, { wait: at }];
/** the Sort control: the "Sort by" chip on wide, the "Sort" action in the phone's top bar */
const sortControl: Target = { role: 'button', name: '/^Sort/' };
const deleteListUndo = (id = '{list.id}'): Op => ({ api: { method: 'DELETE', path: `/api/lists/${id}` } });
/** a fresh to-do list; `tasks` are listed top to bottom. Deleted when the flow ends; leaves the page open on the list. */
const freshTodo = (name: string, tasks: Array<Record<string, unknown>>, as = 'list'): Op[] => [
  { api: { method: 'POST', path: '/api/lists', body: { title: name, kind: 'todo' }, as }, undo: [deleteListUndo(`{${as}.id}`)] },
  ...[...tasks].reverse().map((body): Op => ({ api: { method: 'POST', path: `/api/lists/{${as}.id}/items`, body } })),
  { goto: `/lists/{${as}.id}` },
  ...onList(name),
];

// ----------------------------------------------------------------------------------------------------- shopping lists by aisle

/** an aisle's heading button: "Produce 2" (emoji hidden), optionally with its count */
const aisleHead = (label: string, n?: number): Target => ({ role: 'button', name: n === undefined ? `/^${label}\\s*\\d+$/` : `/^${label}\\s*${n}$/` });
/** the aisle headings on screen, top to bottom, by aisle id */
const aisleOrder = (...order: string[]): Op => ({ order: { target: { css: '[data-aisle-head]' }, attr: 'data-aisle-head', equals: order } });
/** a drag as a person does it: the mouse on wide screens, press and hold on the phone */
const dragTo = (from: Target, to: Target, toY: number): Op[] => [
  { drag: { from, to, toY }, layouts: wide },
  { drag: { from, to, toY, mode: 'touch', hold: 500 }, layouts: phone },
];
/** a fresh shopping list (items top to bottom, placed by the Worker's dictionary) switched to By aisle */
const freshByAisle = (name: string, titles: string[]): Op[] => [
  ...fresh(name, titles),
  { tap: sortControl },
  { tap: { role: 'menuitemradio', name: 'By aisle' } },
  { visible: { css: '[data-aisle-head]' } },
];

/** the task's flows, once for the sheet (phone) and once for the docked pane (wide): the same behaviour in `T` */
const taskFlows = (T: Target, layouts: string[]): Flow[] => [
      {
        layouts,
        name: 'a description is saved when you leave it, and shows under the title',
        ops: [
          ...freshTodo('Notes {tag}', [{ title: 'Alpha' }]),
          ...openTask('Alpha', T),
          { fill: { role: 'textbox', name: 'Description', in: T, value: 'Bring the ladder {tag}' } },
          { press: 'Escape' },
          { notVisible: T },
          { visible: { text: 'Bring the ladder {tag}' } },
          { reload: true },
          { visible: { text: 'Bring the ladder {tag}' } },
          { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'Alpha', notes: 'Bring the ladder {tag}' }, count: 1 } },
        ],
      },
      {
        layouts,
        name: 'the title edits in place in the sheet',
        ops: [
          ...freshTodo('Retitle {tag}', [{ title: 'Alpha' }]),
          ...openTask('Alpha', T),
          { tap: { role: 'button', name: 'Alpha', exact: true, in: T } },
          { fill: { role: 'textbox', name: 'Task name', in: T, value: 'Beta {tag}' } },
          { press: 'Enter' },
          { visible: { role: 'button', name: 'Beta {tag}', exact: true, in: T } },
          { press: 'Escape' },
          { visible: checkbox('Beta {tag}') },
          { count: { ...checkbox('Alpha'), n: 0 } },
        ],
      },
    ];

// -------------------------------------------------------------------------------------------------------------------- subtasks

const addTo = (path: string, body: Record<string, unknown>, as?: string): Op => ({ api: { method: 'POST', path, body, ...(as ? { as } : {}) } });
/**
 * A fresh to-do list with two families: Mom (Cookbook, Scarf, Slippers) and Dad (Wallet, Headphones), then Wrapping paper and
 * Stamps. Top to bottom: Mom, Dad, Wrapping paper, Stamps. Deleted when the flow ends; leaves the page open on the list.
 */
export const familyTodo = (name: string, checks = true): Op[] => [
  { goto: '/lists' },
  { api: { method: 'POST', path: '/api/lists', body: { title: name, kind: 'todo' }, as: 'list' }, undo: [deleteListUndo()] },
  addTo('/api/lists/{list.id}/items', { title: 'Stamps' }),
  addTo('/api/lists/{list.id}/items', { title: 'Wrapping paper' }),
  addTo('/api/lists/{list.id}/items', { title: 'Dad' }, 'dad'),
  addTo('/api/lists/{list.id}/items', { title: 'Wallet', parent_id: '{dad.id}' }),
  addTo('/api/lists/{list.id}/items', { title: 'Headphones', parent_id: '{dad.id}' }),
  addTo('/api/lists/{list.id}/items', { title: 'Mom' }, 'mom'),
  addTo('/api/lists/{list.id}/items', { title: 'Cookbook', parent_id: '{mom.id}' }),
  addTo('/api/lists/{list.id}/items', { title: 'Scarf', parent_id: '{mom.id}' }),
  addTo('/api/lists/{list.id}/items', { title: 'Slippers', parent_id: '{mom.id}' }),
  { goto: '/lists/{list.id}' },
  ...(checks ? onList(name) : [{ wait: checkbox('Cookbook') } as Op]),
];
export const progress = (done: number, total: number): Check => ({ visible: { text: `${done} of ${total}` } });
/** a shopping list with Pasta (a product: Penne and Spaghetti) and Costco (a store: Paper towels), switched to By aisle */
const familyShop = (name: string, checks = true): Op[] => [
  { goto: '/lists' },
  { api: { method: 'POST', path: '/api/lists', body: { title: name, kind: 'shopping' }, as: 'list' }, undo: [deleteListUndo()] },
  addTo('/api/lists/{list.id}/items', { title: 'Costco' }, 'costco'),
  addTo('/api/lists/{list.id}/items', { title: 'Paper towels', parent_id: '{costco.id}' }),
  addTo('/api/lists/{list.id}/items', { title: 'Pasta' }, 'pasta'),
  addTo('/api/lists/{list.id}/items', { title: 'Penne', parent_id: '{pasta.id}' }),
  addTo('/api/lists/{list.id}/items', { title: 'Spaghetti', parent_id: '{pasta.id}' }),
  { goto: '/lists/{list.id}' },
  ...(checks ? onList(name) : [{ wait: checkbox('Costco') } as Op]),
  { tap: sortControl },
  { tap: { role: 'menuitemradio', name: 'By aisle' } },
  checks ? { visible: { css: '[data-aisle-head]' } } : { wait: { css: '[data-aisle-head]' } },
];

/** the Subtasks block and the Subtask of picker, once in the sheet (phone) and once in the docked pane (wide) */
const subtaskSheetFlows = (T: Target, layouts: string[], where: string): Flow[] => [
  {
    layouts,
    name: `subtasks are added from the task, one after another without leaving the field, and stay after a reload (${where})`,
    ops: [
      ...familyTodo('Sub add {tag}'),
      ...openTask('Mom', T),
      { visible: { text: '0 of 3', in: T } },
      { fill: { label: 'Add a subtask to Mom', exact: true, in: T, value: 'Candles' } },
      { press: { key: 'Enter', on: { label: 'Add a subtask to Mom', exact: true, in: T } } },
      { visible: { ...checkbox('Candles'), in: T } },
      { focused: { label: 'Add a subtask to Mom', exact: true, in: T } },
      { fill: { label: 'Add a subtask to Mom', exact: true, in: T, value: 'Mistletoe' } },
      { press: { key: 'Enter', on: { label: 'Add a subtask to Mom', exact: true, in: T } } },
      { visible: { text: '0 of 5', in: T } },
      { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'Mistletoe' }, count: 1 } },
      { press: 'Escape' },
      { visible: { text: '0 of 5' } },
      { reload: true },
      { visible: { text: '0 of 5' } },
    ],
  },
  {
    layouts,
    name: `a subtask can be ticked and removed in the block, and the count follows (${where})`,
    ops: [
      ...familyTodo('Sub tick {tag}'),
      ...openTask('Mom', T),
      { tap: { ...checkbox('Scarf'), in: T } },
      { visible: { text: '1 of 3', in: T } },
      { tap: { role: 'button', name: 'Remove Cookbook', exact: true, in: T } },
      { visible: { text: '1 of 2', in: T } },
      { count: { ...checkbox('Cookbook'), n: 0 } },
      { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'Cookbook' }, count: 0 } },
    ],
  },
];

// ------------------------------------------------------------------------------------------------------------------ features

export const lists: Feature[] = [
  {
    id: 'lists',
    title: 'Lists',
    description:
      'Shared lists (Groceries, Costco...): items to tick, add, edit and clear. Wide screens show all lists in a sidebar beside the open one; the phone shows one list at a time with the lists as a row of chips under the top bar (Starred first when something is starred, a last "All lists" chip opens the Lists sheet). /lists opens the household grocery list; an unknown id says so.',
    routes: ['/lists', '/lists/:id'],
    owns: SRC,
    reach: [{ goto: '/lists' }],
    states: { default: { about: 'opens the grocery list (Groceries)' } },
    checks: [
      ...onList('Groceries'),
      { visible: { role: 'checkbox' } },
      { visible: editButton('Groceries') },
      // shopping rows show the title only: no notes, stars or due dates
      { notText: 'not too ripe' },
      { count: { role: 'button', name: '/^Star /', n: 0 } },
      { visible: inlineField('Groceries') },
    ],
    flows: [
      {
        name: 'add and tick',
        about: 'Adds two items to Groceries and ticks one: it moves into the collapsed done list.',
        ops: [
          { goto: '/lists', undo: [{ do: { name: 'lists.deleteItems', args: { list: 'groceries', titles: ['Crackers {tag}', 'Oat milk {tag}'] } } }] },
          ...onList('Groceries'),
          ...addItem('Groceries', 'Crackers {tag}'),
          { visible: checkbox('Crackers {tag}') },
          ...fieldEmpty('Groceries'),
          ...addItem('Groceries', 'Oat milk {tag}'),
          { visible: checkbox('Oat milk {tag}') },
          { tap: checkbox('Crackers {tag}') },
          openTicked,
          { checked: checkbox('Crackers {tag}') },
          { visible: checkbox('Oat milk {tag}') },
        ],
      },
      {
        name: 'ticked items keep their list order, before and after a reload; untick puts an item back among the open ones',
        about: 'Tick D, B, E in that order: open items stay put, checked ones follow in list order (B, D, E), not tick order. Untick B: it goes back among the open ones.',
        layouts: phone,
        ops: [
          ...fresh('Order {tag}'),
          AE('A', 'B', 'C', 'D', 'E'),
          { tap: checkbox('D') },
          openTicked,
          { tap: checkbox('B') },
          { tap: checkbox('E') },
          AE('A', 'C', 'B', 'D', 'E'),
          { checked: checkbox('E') },
          { unchecked: checkbox('A') },
          { reload: true },
          ...onList('Order {tag}'),
          openTicked,
          AE('A', 'C', 'B', 'D', 'E'),
          { checked: checkbox('B') },
          { tap: checkbox('B') },
          { unchecked: checkbox('B') },
          AE('A', 'B', 'C', 'D', 'E'),
        ],
      },
    ],
  },
  {
    id: 'lists.switch',
    title: 'Switch list',
    description:
      'Move between lists: the sidebar on wide screens, the chip row under the top bar on the phone (the open list is marked in both).',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists' }, { tap: navLink('/Costco/') }],
    states: { default: { layouts: phone, functional: false } },
    checks: [
      { url: '/lists/costco' },
      ...onList('Costco'),
      { notVisible: sheet },
      // exactly one list is marked as the current page
      { count: { css: 'nav[aria-label="Lists"] [aria-current="page"]', n: 1 } },
    ],
    flows: [
      {
        name: 'the sidebar switches lists and marks the open one',
        layouts: wide,
        ops: [
          { goto: '/lists' },
          { attr: { target: navLink('/Groceries/'), name: 'aria-current', equals: 'page' } },
          { tap: navLink('/Costco/') },
          { url: '/lists/costco' },
          { visible: heading('Costco') },
          { attr: { target: navLink('/Costco/'), name: 'aria-current', equals: 'page' } },
          { notVisible: { role: 'dialog', name: 'Lists', exact: true } },
        ],
      },
    ],
  },
  {
    id: 'lists.switcher',
    title: 'Lists sheet',
    description:
      'Phone: the last chip ("All lists") opens the Lists sheet: every list with its emoji and open count (and "Synced to your Tasks" when the adult syncs it), a hint to press and hold to move one, and New list in the footer. Tapping a list switches to it and closes the sheet.',
    routes: [],
    sheets: ['lists-switcher'],
    layouts: phone,
    owns: SRC,
    reach: [{ goto: '/lists' }, ...openSheet('Groceries')],
    states: { default: {} },
    checks: [
      { visible: { text: 'Press and hold a list to move it' } },
      { visible: { role: 'button', name: 'New list', exact: true, in: sheet } },
      { visible: { role: 'link', name: '/Costco/', in: sheet } },
      { attr: { target: { role: 'link', name: '/Groceries/', in: sheet }, name: 'aria-current', equals: 'page' } },
      { visible: { text: '/\\d+ open/' } },
    ],
    flows: [
      {
        name: 'the sheet counts open items per list and closes with Escape',
        ops: [
          ...fresh('Count {tag}', ['A', 'B', 'C']),
          ...openSheet('Count {tag}'),
          { visible: { role: 'link', name: '/Count {tag}.*3 open/', in: sheet } },
          { press: 'Escape' },
          { notVisible: sheet },
          { tap: checkbox('A') },
          ...openSheet('Count {tag}'),
          { visible: { role: 'link', name: '/Count {tag}.*2 open/', in: sheet } },
        ],
      },
    ],
  },
  {
    id: 'lists.add-item',
    title: 'Add an item',
    description:
      "The list's own inline Add field (the first row of a shopping list, also focused by ?add=1; the up-arrow Add button shows once there is text). Phone also: the tab bar + (its List item tile) opens the Add item sheet for the open list (the grocery list from other screens), which stays open and cleared for several items in a row; Done closes. A new item shows on the list at once.",
    routes: [],
    sheets: ['add-list-item'],
    owns: [...SRC, 'packages/core/web/src/shell/AddMenu.tsx'],
    reach: [{ goto: '/lists/groceries' }, ...openAdder('Groceries')],
    states: { default: { layouts: phone } },
    checks: [
      { visible: { role: 'dialog', name: 'Add to Groceries' } },
      { visible: sheetField('Groceries') },
      { focused: sheetField('Groceries') },
      { visible: { role: 'button', name: 'Done', in: { role: 'dialog', name: 'Add to Groceries' } } },
    ],
    flows: [
      {
        name: 'adds several items to the open list in a row; Done closes; they show on the list',
        layouts: phone,
        ops: [
          { goto: '/lists', undo: [{ do: { name: 'lists.deleteItems', args: { list: 'costco', titles: ['Bagels {tag}', 'Cheese {tag}'] } } }] },
          ...switchTo('Costco', 'Groceries'),
          ...onList('Costco'),
          ...openAdder('Costco'),
          { focused: sheetField('Costco') },
          ...addViaSheet('Costco', 'Bagels {tag}'),
          { value: { target: sheetField('Costco'), equals: '' } },
          { focused: sheetField('Costco') },
          ...addViaSheet('Costco', 'Cheese {tag}'),
          { visible: checkbox('Bagels {tag}') },
          { visible: checkbox('Cheese {tag}') },
          // the sheet lists what it added, newest first
          { order: { target: { role: 'listitem', in: { role: 'list', name: 'Added' } }, equals: ['Cheese {tag}', 'Bagels {tag}'] } },
          ...doneAdding('Costco'),
          itemApi('costco', 'Bagels {tag}', 1),
          itemApi('costco', 'Cheese {tag}', 1),
        ],
      },
      {
        name: 'the + from another list adds to that list, from another screen to the grocery list',
        layouts: phone,
        ops: [
          { goto: '/lists/costco' },
          ...openAdder('Costco'),
          { tap: { role: 'button', name: 'Done', in: { role: 'dialog', name: 'Add to Costco' } } },
          { notVisible: { role: 'dialog', name: 'Add to Costco' } },
          { goto: '/' },
          { tap: { role: 'button', name: 'Add', exact: true } },
          { tap: { role: 'button', name: '/^List item/' } },
          { visible: { role: 'dialog', name: 'Add to Groceries' } },
        ],
      },
    ],
  },
  {
    id: 'lists.item-edit',
    title: 'Edit an item',
    description:
      'Tapping an item\'s name edits it in place: the text itself becomes editable (a textbox named "Item name", no input box appears), Enter or leaving saves, Escape cancels, emptying it deletes, and the trash button shows only while editing. A tap ticks only via the check box.',
    routes: [],
    layouts: phone,
    owns: SRC,
    reach: [{ goto: '/lists/groceries' }, { tap: titleButton('/Birthday candles/') }],
    states: { default: {} },
    checks: [
      { visible: { role: 'textbox', name: 'Item name', hasText: 'Birthday candles' } },
      { visible: { role: 'button', name: 'Delete Birthday candles' } },
      // the title is the editable element itself: no <input> in the row
      { count: { css: 'li[data-item] input', n: 0 } },
    ],
    flows: [
      {
        name: 'renames an item with Enter and keeps it after a reload',
        ops: [
          ...fresh('Edit {tag}', ['A', 'B']),
          { count: { role: 'button', name: 'Delete A', n: 0 } },
          { tap: titleButton('A') },
          { count: { css: 'li[data-item] input', n: 0 } },
          { visible: { role: 'button', name: 'Delete A', exact: true } },
          { fill: { label: 'Item name', value: 'Apple {tag}' } },
          { press: 'Enter' },
          { visible: checkbox('Apple {tag}') },
          { count: { label: 'Item name', n: 0 } },
          { count: { role: 'button', name: '/^Delete /', n: 0 } },
          { count: { ...checkbox('A'), n: 0 } },
          { reload: true },
          { visible: checkbox('Apple {tag}') },
          { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'Apple {tag}' }, count: 1 } },
        ],
      },
      {
        name: 'Escape cancels an edit',
        ops: [
          ...fresh('Cancel {tag}', ['A']),
          { tap: titleButton('A') },
          { fill: { label: 'Item name', value: 'zzz' } },
          { press: 'Escape' },
          { count: { label: 'Item name', n: 0 } },
          { count: { role: 'button', name: '/^Delete /', n: 0 } },
          { visible: checkbox('A') },
          { count: { ...checkbox('zzz'), n: 0 } },
        ],
      },
    ],
    scan: false,
  },
  {
    id: 'lists.manage',
    title: 'Create, rename and archive lists',
    description:
      'New list (the wide header button; on the phone the Lists sheet footer): name, emoji and kind (Shopping or To-do, with a hint); saving opens the new list. Rename or archive from the pencil on the open list ("Edit list" in the phone\'s top bar; the Edit list sheet has Archive list and Save, Escape closes it); Archive asks first and the list disappears. A blank name is refused. Each adult\'s Google Tasks sync of a list is set up in Settings and shown as "Synced to your Tasks" in the sheet.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists' }, ...openSheet('Groceries'), { tap: { role: 'button', name: 'New list', exact: true } }],
    states: { default: {} },
    checks: [
      { visible: { role: 'dialog', name: 'New list' } },
      { visible: { role: 'textbox', name: 'List name' } },
      { visible: { role: 'textbox', name: 'Emoji' } },
      { attr: { target: { role: 'button', name: 'To-do' }, name: 'aria-pressed', equals: 'true' } },
      { visible: { role: 'button', name: 'Add list' } },
    ],
    flows: [
      {
        name: 'makes a new list, adds to it, renames it, asks before archiving (Cancel keeps it), then archives it',
        layouts: phone,
        ops: [
          { goto: '/lists', undo: [{ do: { name: 'lists.archiveTitled', args: { titles: ['Party {tag}', 'Party {tag} again'] } } }] },
          ...openSheet('Groceries'),
          { tap: { role: 'button', name: 'New list', exact: true } },
          { fill: { role: 'textbox', name: 'List name', in: { role: 'dialog', name: 'New list' }, value: 'Party {tag}' } },
          // a shopping list has the inline field (a to-do list, the default kind, has Add a task)
          { tap: { role: 'button', name: 'Shopping', in: { role: 'dialog', name: 'New list' } } },
          { tap: { role: 'button', name: 'Add list', in: { role: 'dialog', name: 'New list' } } },
          { url: '/\\/lists\\/l-[0-9a-f]+$/' },
          ...onList('Party {tag}'),
          ...addItem('Party {tag}', 'Balloons'),
          { visible: checkbox('Balloons') },
          // rename
          { tap: editButton('Party {tag}') },
          { fill: { role: 'textbox', name: 'List name', in: { role: 'dialog', name: 'Edit list' }, value: 'Party {tag} again' } },
          { tap: { role: 'button', name: 'Save', in: { role: 'dialog', name: 'Edit list' } } },
          ...onList('Party {tag} again'),
          // archive asks first: Cancel keeps the list
          { tap: editButton('Party {tag} again') },
          { tap: { role: 'button', name: 'Archive list', in: { role: 'dialog', name: 'Edit list' } } },
          { tap: { role: 'button', name: 'Cancel', in: { role: 'dialog', name: 'Archive Party {tag} again?' } } },
          { notVisible: { role: 'dialog', name: 'Archive Party {tag} again?' } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: 'Edit list' } },
          ...onList('Party {tag} again'),
          // then archives it
          { tap: editButton('Party {tag} again') },
          { tap: { role: 'button', name: 'Archive list', in: { role: 'dialog', name: 'Edit list' } } },
          { tap: { role: 'button', name: 'Archive', exact: true, in: { role: 'dialog', name: 'Archive Party {tag} again?' } } },
          { url: '/\\/lists$/' },
          { notText: 'Party {tag} again' },
          ...openSheet('Groceries'),
          { count: { role: 'link', name: '/Party {tag} again/', in: sheet, n: 0 } },
        ],
      },
      {
        name: 'a new list takes its kind, an emoji and a name',
        layouts: phone,
        about: 'Shopping or To-do changes the hint; the emoji shows in the phone sheet; a blank name is refused with a message; Cancel closes.',
        ops: [
          { goto: '/lists', undo: [{ do: { name: 'lists.archiveTitled', args: { titles: ['Kind {tag}'] } } }] },
          ...openSheet('Groceries'),
          { tap: { role: 'button', name: 'New list', exact: true } },
          { visible: { text: 'Stars, descriptions, due dates and a detail view.' } },
          { tap: { role: 'button', name: 'Shopping' } },
          { attr: { target: { role: 'button', name: 'Shopping' }, name: 'aria-pressed', equals: 'true' } },
          { visible: { text: 'Tick items off and edit them in place.' } },
          { tap: { role: 'button', name: 'Add list', in: { role: 'dialog', name: 'New list' } } },
          { visible: { role: 'alert', hasText: 'Give the list a name.' } },
          { url: '/\\/lists$/' },
          { fill: { role: 'textbox', name: 'List name', in: { role: 'dialog', name: 'New list' }, value: 'Kind {tag}' } },
          { fill: { role: 'textbox', name: 'Emoji', in: { role: 'dialog', name: 'New list' }, value: '🎉' } },
          { tap: { role: 'button', name: 'Add list', in: { role: 'dialog', name: 'New list' } } },
          { url: '/\\/lists\\/l-[0-9a-f]+$/' },
          ...onList('Kind {tag}'),
          { count: { role: 'checkbox', n: 0 } },
          // phone: the sheet shows the emoji
          ...openSheet('Kind {tag}'),
          { visible: { text: '🎉', in: sheet }, layouts: phone },
          { press: 'Escape', layouts: phone },
          // the edit sheet starts from the list's own values; Escape leaves it alone
          { tap: editButton('Kind {tag}') },
          { value: { target: { role: 'textbox', name: 'List name', in: { role: 'dialog', name: 'Edit list' } }, equals: 'Kind {tag}' } },
          { value: { target: { role: 'textbox', name: 'Emoji', in: { role: 'dialog', name: 'Edit list' } }, equals: '🎉' } },
          { attr: { target: { role: 'button', name: 'Shopping', in: { role: 'dialog', name: 'Edit list' } }, name: 'aria-pressed', equals: 'true' } },
          { press: 'Escape' },
          { notVisible: { role: 'dialog', name: 'Edit list' } },
          ...onList('Kind {tag}'),
        ],
      },
    ],
  },
  {
    id: 'lists.reorder',
    title: 'Reorder items and lists',
    description:
      'Drag an item or a list to a new place (mouse; press and hold on touch; Alt+Up/Down moves one place, keeping focus); the order is kept after a reload. A failed move rolls back and says so. Items drag by their grip handle; there are no re-order buttons or "Edit order".',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists' }, ...openSheet('Groceries')],
    states: { default: {} },
    // no re-order buttons or Edit order; the phone sheet keeps New list and its hint
    checks: [
      { count: { role: 'button', name: '/^Re-order/', n: 0 } },
      { count: { role: 'button', name: '/^Move /', n: 0 } },
      { count: { role: 'button', name: 'Edit order', n: 0 } },
      { visible: { role: 'checkbox' } },
      { visible: { text: 'Press and hold a list to move it' }, layouts: phone },
      { visible: { role: 'button', name: 'New list', exact: true } },
    ],
    flows: [
      {
        name: 'moves a list with Alt+Up / Alt+Down; the new order is kept after a reload',
        about: 'Sidebar on wide, Lists sheet on the phone.',
        ops: [
          { goto: '/lists' },
          { do: { name: 'lists.order', as: 'order0' }, undo: [{ do: { name: 'lists.putOrder', args: { from: 'order0' } } }] },
          ...openSheet('Groceries'),
          { focus: listLink('/Costco/', 'phone'), layouts: phone },
          { focus: listLink('/Costco/', 'tablet'), layouts: wide },
          { press: 'Alt+ArrowUp' },
          { do: { name: 'lists.expectFirst', args: { id: 'costco' } } },
          { focused: listLink('/Costco/', 'phone'), layouts: phone },
          { focused: listLink('/Costco/', 'tablet'), layouts: wide },
          { reload: true },
          { do: { name: 'lists.expectFirst', args: { id: 'costco' } } },
          ...openSheet('Groceries'),
          { focus: listLink('/Costco/', 'phone'), layouts: phone },
          { focus: listLink('/Costco/', 'tablet'), layouts: wide },
          { press: 'Alt+ArrowDown' },
          { do: { name: 'lists.expectFirst', args: { id: 'groceries' } } },
        ],
      },
      {
        name: 'wide: drags a list in the sidebar to a new place and the order sticks',
        layouts: wide,
        ops: [
          { goto: '/lists' },
          { do: { name: 'lists.order', as: 'order0' }, undo: [{ do: { name: 'lists.putOrder', args: { from: 'order0' } } }] },
          { order: { target: listLinks('tablet'), attr: 'data-list', equals: SEEDED, filter: '.' } },
          { drag: { from: { role: 'listitem', in: sidebar, nth: 0 }, to: { role: 'listitem', in: sidebar, nth: 2 }, toY: 0.85 } },
          { order: { target: listLinks('tablet'), attr: 'data-list', equals: ids('costco', 'hardware', 'groceries', 'weekend', 'gifts', 'packing'), filter: '.' } },
          { reload: true },
          { order: { target: listLinks('tablet'), attr: 'data-list', equals: ids('costco', 'hardware', 'groceries', 'weekend', 'gifts', 'packing'), filter: '.' } },
        ],
      },
    ],
    scan: false,
  },
  {
    id: 'lists.starred',
    title: 'Starred',
    description:
      'Starred (/lists/starred): the open starred tasks of every to-do list, grouped by list, with the star count in the sidebar / chip row (Starred is the first stop). Tick, unstar or open a task from here; an "Add a task" button opens the New task sheet with the star already on. Unstarring takes a task out.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists/starred' }],
    states: { default: { about: 'the two seeded starred tasks: tires (Weekend to-dos) and the watercolour set (Gift ideas)' } },
    checks: [
      { visible: { role: 'heading', name: '/^Starred/' }, layouts: wide },
      { attr: { target: navLink('/^Starred/'), name: 'aria-current', equals: 'page' } },
      { visible: checkbox('Swap summer and winter tires') },
      { visible: checkbox('Felix: watercolour set') },
      { visible: { role: 'button', name: 'Add a task', exact: true } },
      { visible: { text: 'Starred tasks from every to-do list.' } },
      { count: { role: 'button', name: 'Delete Swap summer and winter tires', n: 0 } },
    ],
    flows: [
      {
        name: 'starring a task puts it on Starred, unstarring there takes it off',
        about: 'Star a task on its own list: it appears under its list on Starred and in the count; Unstar on Starred removes it, and the list shows it unstarred.',
        layouts: phone,
        ops: [
          ...freshTodo('Star {tag}', [{ title: 'Water plants' }]),
          { tap: { role: 'button', name: 'Star Water plants', exact: true } },
          { visible: { role: 'button', name: 'Unstar Water plants', exact: true } },
          { goto: '/lists/starred' },
          { visible: checkbox('Water plants') },
          { visible: { text: 'Star {tag}' } },
          { tap: { role: 'button', name: 'Unstar Water plants', exact: true } },
          { count: { ...checkbox('Water plants'), n: 0 } },
          { goto: '/lists/{list.id}' },
          { visible: { role: 'button', name: 'Star Water plants', exact: true } },
        ],
      },
      {
        name: 'ticking a starred task on Starred completes it on its list',
        layouts: phone,
        ops: [
          ...freshTodo('Starred tick {tag}', [{ title: 'Pay the bill', starred: true }]),
          { goto: '/lists/starred' },
          { tap: checkbox('Pay the bill') },
          { count: { ...checkbox('Pay the bill'), n: 0 } },
          { goto: '/lists/{list.id}' },
          openTicked,
          { checked: checkbox('Pay the bill') },
        ],
      },
    ],
  },
  {
    id: 'lists.add-task',
    title: 'Add a task',
    description:
      'To-do lists (and Starred) have an "Add a task" button instead of an inline field; the + on a to-do list or Starred offers a Task tile. Both open New task: title, description, the list (a chip, the open list by default), a due date and a star chip (on by default from Starred), then Add task. The task shows at the top of its list at once with its description, due date and star.',
    routes: [],
    sheets: ['add-task'],
    owns: [...SRC, 'packages/core/web/src/shell/AddMenu.tsx'],
    reach: [{ goto: '/lists/weekend' }, { tap: { role: 'button', name: 'Add a task', exact: true } }],
    states: { default: { about: 'New task over Weekend to-dos, nothing typed' } },
    checks: [
      { visible: addTaskSheet },
      { focused: { role: 'textbox', name: 'Task', in: addTaskSheet } },
      { visible: { role: 'textbox', name: 'Description', in: addTaskSheet } },
      { visible: { role: 'button', name: 'List: Weekend to-dos', in: addTaskSheet } },
      { visible: { css: 'input[type="date"]', in: addTaskSheet, visible: false } },
      { attr: { target: { role: 'button', name: 'Star', exact: true, in: addTaskSheet }, name: 'aria-pressed', equals: 'false' } },
      // nothing to add until it has a title
      { attr: { target: { role: 'button', name: 'Add task', exact: true, in: addTaskSheet }, name: 'disabled', matches: '.*' } },
    ],
    flows: [
      {
        name: 'adds a task with a description, due date and star at the top of the list',
        layouts: phone,
        ops: [
          ...freshTodo('Add task {tag}', [{ title: 'A' }, { title: 'B' }]),
          { tap: { role: 'button', name: 'Add a task', exact: true } },
          { fill: { role: 'textbox', name: 'Task', in: addTaskSheet, value: 'New {tag}' } },
          { fill: { role: 'textbox', name: 'Description', in: addTaskSheet, value: 'details {tag}' } },
          { fill: { ...dateInput(addTaskSheet), value: '2026-10-14' } },
          { visible: { text: 'Wed, Oct 14', in: addTaskSheet } },
          { tap: { role: 'button', name: 'Star', exact: true, in: addTaskSheet } },
          { attr: { target: { role: 'button', name: 'Star', exact: true, in: addTaskSheet }, name: 'aria-pressed', equals: 'true' } },
          { tap: { role: 'button', name: 'Add task', exact: true, in: addTaskSheet } },
          { notVisible: addTaskSheet },
          titles('New {tag}', 'A', 'B'),
          { visible: { role: 'button', name: 'Unstar New {tag}', exact: true } },
          { visible: { text: 'details {tag}' } },
          { visible: { text: 'Wed, Oct 14' } },
          { api: { path: '/api/lists/{list.id}', pick: 'items', where: { title: 'New {tag}', notes: 'details {tag}' }, count: 1 } },
        ],
      },
      {
        name: 'from Starred the star is on, the list can be chosen, and the task joins Starred',
        layouts: phone,
        ops: [
          { goto: '/lists/starred', undo: [{ do: { name: 'lists.deleteItems', args: { list: 'gifts', titles: ['From Starred {tag}'] } } }] },
          { tap: { role: 'button', name: 'Add a task', exact: true } },
          { attr: { target: { role: 'button', name: 'Star', exact: true, in: addTaskSheet }, name: 'aria-pressed', equals: 'true' } },
          { tap: { role: 'button', name: '/^List: /', in: addTaskSheet } },
          { tap: { role: 'menuitemradio', name: '/Gift ideas/' } },
          { visible: { role: 'button', name: 'List: Gift ideas', in: addTaskSheet } },
          { fill: { role: 'textbox', name: 'Task', in: addTaskSheet, value: 'From Starred {tag}' } },
          { tap: { role: 'button', name: 'Add task', exact: true, in: addTaskSheet } },
          { notVisible: addTaskSheet },
          { visible: checkbox('From Starred {tag}') },
          { api: { path: '/api/lists/gifts', pick: 'items', where: { title: 'From Starred {tag}' }, count: 1 } },
        ],
      },
    ],
  },
  {
    id: 'lists.task',
    layouts: phone,
    title: 'Task detail',
    description:
      'A to-do row\'s chevron ("Open {title}"), its notes or due chip, or a task on Today, Starred or the calendar opens the Task sheet (a modal; on the Lists screen from 1000 px wide it is the docked pane instead, see lists.task-pane): star, the list chip (move to another to-do list), the title (edits in place), a description that saves when you leave it, the due date (set or clear, late dates say how late), Delete (asks first) and Mark done / Mark not done.',
    routes: [],
    sheets: ['list-task'],
    owns: SRC,
    reach: [{ goto: '/lists/weekend' }, ...openTask('Swap summer and winter tires')],
    states: { default: { about: 'the seeded starred, overdue tires task with a description' } },
    checks: [
      { visible: taskSheet },
      { visible: { role: 'button', name: 'Unstar', exact: true, in: taskSheet } },
      { visible: { role: 'button', name: 'List: Weekend to-dos', in: taskSheet } },
      { visible: { role: 'button', name: 'Swap summer and winter tires', exact: true, in: taskSheet } },
      { value: { target: { role: 'textbox', name: 'Description', in: taskSheet }, equals: 'Canadian Tire, ask about storage. Rims are in the garage loft.' } },
      { visible: { text: 'Sat, Oct 10 · 2 days late', in: taskSheet } },
      { visible: { role: 'button', name: 'Clear due date', in: taskSheet } },
      { visible: { role: 'button', name: 'Delete', exact: true, in: taskSheet } },
      { visible: { role: 'button', name: 'Mark done', exact: true, in: taskSheet } },
    ],
    flows: taskFlows(taskSheet, phone),
  },
  {
    id: 'lists.task-pane',
    title: 'Task pane',
    description:
      'On the Lists screen from 1000 px wide (the wall frame, landscape tablets) a to-do task opens in a pane docked to the right of the list instead of the modal: the same details and behaviour as the Task sheet. The open row is highlighted (aria-current), the pane closes with its X, Esc, Mark done or Delete, a move to another list keeps it open, and with nothing selected the list has the full width. Starred uses the pane too; Today and the calendar still open the sheet.',
    routes: [],
    layouts: wide,
    owns: SRC,
    reach: [{ goto: '/lists/weekend' }, ...openTask('Swap summer and winter tires', taskPane)],
    states: { default: { about: 'the seeded starred, overdue tires task with a description, open in the pane' } },
    checks: [
      { visible: taskPane },
      { count: { role: 'dialog', name: 'Task', n: 0 } },
      { attr: { target: { css: 'li[data-item]', has: checkbox('Swap summer and winter tires') }, name: 'aria-current', equals: 'true' } },
      { visible: { role: 'button', name: 'Unstar', exact: true, in: taskPane } },
      { visible: { role: 'button', name: 'List: Weekend to-dos', in: taskPane } },
      { visible: { role: 'button', name: 'Swap summer and winter tires', exact: true, in: taskPane } },
      { value: { target: { role: 'textbox', name: 'Description', in: taskPane }, equals: 'Canadian Tire, ask about storage. Rims are in the garage loft.' } },
      { visible: { text: 'Sat, Oct 10 · 2 days late', in: taskPane } },
      { visible: { role: 'button', name: 'Close task', exact: true, in: taskPane } },
      { visible: { role: 'button', name: 'Delete', exact: true, in: taskPane } },
      { visible: { role: 'button', name: 'Mark done', exact: true, in: taskPane } },
    ],
    flows: taskFlows(taskPane, wide),
  },
  {
    id: 'lists.shopping-column',
    title: 'Shopping right column',
    description:
      'A shopping list on a wide screen is one column of what is left to get. From 1000 px a right column holds "Buy again" (suggestion chips: due, often bought, recently bought, meal ingredients; one tap adds the item and the chip leaves) and "In the cart · N" with a Clear chip (ticked items move out of the main column). Between 701 and 999 px the same two sections sit under the list; the phone keeps its "Done" section. Buy again is simply absent when the suggestions are empty or fail to load.',
    routes: [],
    layouts: wide,
    owns: SRC,
    reach: [{ goto: '/lists/groceries' }, { wait: cartColumn }],
    states: { default: { about: 'Groceries: Buy again offers Milk and Eggs (bought weekly, due again) from the seeded history; For this week\u2019s meals offers up to 5 ingredients of planned meals (Bell peppers for Monday fajitas)' } },
    checks: [
      { visible: cartColumn },
      // the seeded ticked items can be cleared by an earlier flow, so only the heading is checked here (flows below tick their own)
      { visible: { text: '/In the cart · \\d+/', in: cartColumn } },
      // the main column holds only what is left to get: nothing ticked is in it
      { count: { css: 'section li[data-sec="done"]', in: { role: 'main' }, n: 0 } },
      { visible: { role: 'region', name: 'Suggestions for Groceries', in: cartColumn } },
      // history (seeded weekly purchases, due again) and a planned meal's ingredients (fixed clock)
      { visible: { role: 'button', name: '/^Add Milk \\(Every ~week\\)/', in: cartColumn } },
      { visible: { role: 'button', name: '/^Add Bell peppers \\(For Mon: /', in: cartColumn } },
    ],
    flows: [
      {
        name: 'a Buy again chip adds the item at once, the chip goes, and stays gone after a reload',
        ops: [
          { goto: '/lists/groceries', undo: [{ do: { name: 'lists.deleteItems', args: { list: 'groceries', titles: ['Bell peppers'] } } }] },
          { wait: { role: 'button', name: '/^Add Bell peppers /', in: cartColumn } },
          { tap: { role: 'button', name: '/^Add Bell peppers /', in: cartColumn } },
          { visible: checkbox('Bell peppers') },
          { count: { role: 'button', name: '/^Add Bell peppers /', n: 0 } },
          { api: { path: '/api/lists/groceries', pick: 'items', where: { title: 'Bell peppers' }, count: 1 } },
          { reload: true },
          { visible: checkbox('Bell peppers') },
          { count: { role: 'button', name: '/^Add Bell peppers /', n: 0 } },
        ],
      },
      {
        name: 'a ticked item moves to In the cart, Clear removes it, and a list with nothing ticked says so',
        ops: [
          ...fresh('Cart {tag}', ['A', 'B', 'C']),
          { visible: { text: 'In the cart · 0', in: cartColumn } },
          { visible: { text: 'Ticked items wait here until you clear them.', in: cartColumn } },
          { tap: checkbox('B') },
          { visible: { text: 'In the cart · 1', in: cartColumn } },
          // folded behind its heading until opened
          { count: { ...checkbox('B'), n: 0 } },
          { tap: { role: 'button', name: 'In the cart · 1', in: cartColumn } },
          { checked: { ...checkbox('B'), in: cartColumn } },
          { count: { css: 'li[data-sec="open"]', n: 2 } },
          { tap: { role: 'button', name: 'Clear 1 checked', in: cartColumn } },
          { count: { ...checkbox('B'), n: 0 } },
          { visible: { text: 'In the cart · 0', in: cartColumn } },
        ],
      },
    ],
  },
  {
    id: 'lists.subtasks',
    title: 'Subtasks',
    description:
      'One level of subtasks under a to-do or shopping item (docs/design/subtasks.md): indented under the parent with a guide line, a parent shows how many are done with a bar and a chevron that folds them (kept per device). Ticking a parent ticks its subtasks (Undo in the toast). Press and drag a row and slide sideways to indent under the task above or outdent; Tab / Shift+Tab / Alt+Up/Down do the same from the keyboard. By aisle the family stays under a parent that has an aisle, and a parent in Other is flattened: its subtasks are filed by their own names with the parent\u2019s name under the title.',
    routes: [],
    owns: SRC,
    reach: familyTodo('Family {tag}', false),
    states: {
      default: { about: 'a to-do list with Mom (3 subtasks, 1 left ticked later) and Dad (2) above two plain tasks' },
      'aisle-flatten': { about: 'a shopping list By aisle: Pasta keeps Penne and Spaghetti under it, Costco is flattened with Paper towels labelled Costco', reach: familyShop('Aisle family {tag}', false) },
      'pane-open': {
        about: 'Mom open in the docked pane: the Subtasks block (0 of 3, Cookbook, Scarf, Slippers, the add field) and the Subtask of picker is hidden because she has subtasks',
        layouts: wide,
        reach: [...familyTodo('Pane family {tag}', false), ...openTask('Mom', taskPane)],
        checks: [
          { visible: taskPane },
          { visible: { text: 'Subtasks', in: taskPane } },
          { visible: { text: '0 of 3', in: taskPane } },
          { visible: { ...checkbox('Cookbook'), in: taskPane } },
          { visible: { role: 'button', name: 'Remove Scarf', exact: true, in: taskPane } },
          { visible: { label: 'Add a subtask to Mom', exact: true, in: taskPane } },
          { count: { role: 'button', name: '/^Subtask of/', in: taskPane, n: 0 } },
        ],
      },
    },
    checks: [{ visible: { css: 'li[data-item]' } }],
    flows: subtaskSheetFlows(taskPane, wide, 'pane'),
  },
  {
    id: 'lists.sort',
    title: 'To-do sort',
    description:
      'To-do lists sort by My order (drag to reorder) or Due date (soonest first, undated last): a "Sort by" chip beside the title on wide screens, a Sort action in the phone\'s top bar. The choice is kept on the list; Due date order turns dragging off. Shopping lists have the same menu with My order and By aisle (feature lists.aisles).',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists/weekend' }, { tap: sortControl }],
    states: { default: { about: 'the Sort by menu over Weekend to-dos' } },
    checks: [
      { visible: { role: 'menu', name: 'Sort by' } },
      { visible: { role: 'menuitemradio', name: 'My order' } },
      { visible: { role: 'menuitemradio', name: 'Due date' } },
      { count: { role: 'menuitemradio', checked: true, n: 1 } },
    ],
    flows: [
      {
        name: 'Due date puts the soonest first and undated last, and it sticks after a reload',
        ops: [
          ...freshTodo('Sort {tag}', [{ title: 'C' }, { title: 'A', due: '2026-10-20' }, { title: 'B', due: '2026-10-15' }]),
          titles('C', 'A', 'B'),
          { tap: sortControl },
          { tap: { role: 'menuitemradio', name: 'Due date' } },
          titles('B', 'A', 'C'),
          { reload: true },
          titles('B', 'A', 'C'),
          { tap: sortControl },
          { attr: { target: { role: 'menuitemradio', name: 'Due date' }, name: 'aria-checked', equals: 'true' } },
          { tap: { role: 'menuitemradio', name: 'My order' } },
          titles('C', 'A', 'B'),
        ],
      },
      {
        name: 'a task given a date moves up in Due date order',
        ops: [
          ...freshTodo('Sort live {tag}', [{ title: 'C' }, { title: 'A', due: '2026-10-20' }]),
          { tap: sortControl },
          { tap: { role: 'menuitemradio', name: 'Due date' } },
          titles('A', 'C'),
          ...openTask('C', taskSheet).map((o): Op => ({ ...o, layouts: phone })),
          ...openTask('C', taskPane).map((o): Op => ({ ...o, layouts: wide })),
          { fill: { ...dateInput(taskSheet), value: '2026-10-13' }, layouts: phone },
          { fill: { ...dateInput(taskPane), value: '2026-10-13' }, layouts: wide },
          { press: 'Escape' },
          titles('C', 'A'),
        ],
      },
    ],
  },
  {
    id: 'lists.aisles',
    title: 'Shopping list by aisle',
    description:
      'A shopping list\'s Sort by menu has My order and By aisle. By aisle groups the open items under aisle headings (emoji, name, count, chevron) in the list\'s aisle order, store order by default with Other last; tapping a heading collapses it (kept on this device). Dragging an item within its aisle reorders it, dragging it under another aisle\'s heading files it there (the household remembers the pick), and pressing and holding a heading lifts the aisle to move it (saved on the list). Ticked items stay in the cart.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists/groceries' }, { tap: sortControl }],
    states: { default: { about: 'the Sort by menu over Groceries, with the By aisle option' } },
    checks: [
      { visible: { role: 'menu', name: 'Sort by' } },
      { visible: { role: 'menuitemradio', name: 'My order' } },
      { visible: { role: 'menuitemradio', name: 'By aisle' } },
      { count: { role: 'menuitemradio', name: 'Due date', n: 0 } },
    ],
    flows: [
      {
        name: 'By aisle groups the items under headings in store order, collapses a heading, and sticks after a reload',
        ops: [
          ...fresh('Aisle {tag}', ['Milk', 'Bananas', 'Bread', 'Apples']),
          titles('Milk', 'Bananas', 'Bread', 'Apples'),
          { tap: sortControl },
          { tap: { role: 'menuitemradio', name: 'By aisle' } },
          aisleOrder('produce', 'bakery', 'dairy'),
          titles('Bananas', 'Apples', 'Bread', 'Milk'),
          { visible: aisleHead('Produce', 2) },
          // a heading collapses its items; the choice is this device's and survives a reload
          { tap: aisleHead('Produce') },
          { attr: { target: aisleHead('Produce'), name: 'aria-expanded', equals: 'false' } },
          titles('Bread', 'Milk'),
          { reload: true },
          { attr: { target: aisleHead('Produce'), name: 'aria-expanded', equals: 'false' } },
          titles('Bread', 'Milk'),
          { tap: aisleHead('Produce') },
          titles('Bananas', 'Apples', 'Bread', 'Milk'),
          // switching back to My order returns the flat list
          { tap: sortControl },
          { tap: { role: 'menuitemradio', name: 'My order' } },
          titles('Milk', 'Bananas', 'Bread', 'Apples'),
          { count: { css: '[data-aisle-head]', n: 0 } },
        ],
      },
      {
        name: 'an item dragged within its aisle reorders it, and the new spot holds after a reload',
        ops: [
          ...freshByAisle('Aisle drag {tag}', ['Bananas', 'Apples', 'Bread']),
          titles('Bananas', 'Apples', 'Bread'),
          ...dragTo(grip('Apples'), grip('Bananas'), 0.1),
          titles('Apples', 'Bananas', 'Bread'),
          { reload: true },
          titles('Apples', 'Bananas', 'Bread'),
        ],
      },
    ],
  },
  {
    id: 'lists.offline-add',
    title: 'Failed add stays as Not saved',
    description:
      'An add that fails (offline) stays on the list as a "Not saved" row that survives a reload and saves on tap once back online; it can be discarded. The phone sheet marks it Not saved too. Typed text never vanishes.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/lists/groceries' }],
    states: { default: { layouts: phone } },
    checks: [...onList('Groceries'), { count: { role: 'button', name: '/Not saved/', n: 0 } }],
    flows: [
      {
        name: 'a failed add stays as Not saved, survives a reload, and a tap saves it once back online',
        about: 'Generous waits: WebKit\'s offline emulation fails each of the 3 attempts slowly, so giving up takes 4-9 s.',
        timeout: 90_000,
        ops: [
          { goto: '/lists', undo: [{ do: { name: 'lists.deleteItems', args: { list: 'groceries', titles: ['Offline eggs {tag}'] } } }] },
          ...onList('Groceries'),
          { offline: true },
          ...addItem('Groceries', 'Offline eggs {tag}'),
          // typed text never vanishes: it is on screen right away
          { visible: { text: 'Offline eggs {tag}' }, timeout: 2_000 },
          // the retries give up, the optimistic row rolls back, and the text is still there as a "Not saved" row
          { visible: notSaved('Offline eggs {tag}'), timeout: 25_000 },
          { count: { ...checkbox('Offline eggs {tag}'), n: 0 } },
          { visible: { role: 'status', hasText: '/offline/i' } },
          // still there after the app is closed and reopened (online again for the reload)
          { offline: false },
          { reload: true },
          { visible: notSaved('Offline eggs {tag}') },
          { tap: notSaved('Offline eggs {tag}') },
          { visible: checkbox('Offline eggs {tag}') },
          { count: { ...notSaved('Offline eggs {tag}'), n: 0 } },
          itemApi('groceries', 'Offline eggs {tag}', 1),
        ],
      },
      {
        name: 'a failed add can be discarded',
        about: 'Generous waits: see the flow above.',
        timeout: 90_000,
        ops: [
          { goto: '/lists' },
          ...onList('Groceries'),
          { offline: true },
          ...addItem('Groceries', 'Discard me {tag}'),
          { visible: notSaved('Discard me {tag}'), timeout: 25_000 },
          { tap: { role: 'button', name: 'Discard Discard me {tag}', exact: true } },
          { count: { ...notSaved('Discard me {tag}'), n: 0 } },
          itemApi('groceries', 'Discard me {tag}', 0),
        ],
      },
    ],
    scan: false,
  },
];
