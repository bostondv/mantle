import type { Feature, Op, Step, Target } from 'featuremap';

const SRC = ['packages/core/web/src/screens/notes/**', 'packages/core/worker/src/routes/notes.ts', 'e2e/features/notes.ts', 'e2e/actions/notes.ts'];
const phone = ['phone'];
const wide = ['tablet'];

/** The note's save line ("Saving…", "Saved", "Not saved"): the page's only status with that text (the toast region is a status too). */
const saved: Target = { role: 'status', hasText: '/^Saved$/' };
/** A shared note made through the API, opened from its id; deleted again at the end. */
const makeNote = (as: string, title: string, body = '', extra: Record<string, unknown> = {}): Step => ({
  api: { method: 'POST', path: '/api/notes', body: { title, body, ...extra }, as },
  undo: [{ api: { method: 'DELETE', path: `/api/notes/{${as}.note.id}` } }],
});
/** A new blank note from the screen: the toolbar button on wide screens, the tab bar's + and its Note tile on a phone. */
const newNoteFromScreen: Step[] = [
  { tap: { role: 'button', name: 'New note', exact: true }, layouts: wide },
  { tap: { role: 'button', name: 'Add', exact: true }, layouts: phone },
  { tap: { role: 'button', name: '/^Note/' }, layouts: phone },
];
/** Back to the grid from a note: the Back link on a phone, the rail on a tablet. */
const backToGrid: Op[] = [
  { tap: { role: 'link', name: 'Back', exact: true }, layouts: phone },
  { tap: { role: 'link', name: 'Notes', exact: true, in: { role: 'navigation', name: 'Main' } }, layouts: wide },
  { url: '/notes' },
];

export const notes: Feature[] = [
  {
    id: 'notes',
    title: 'Notes',
    description: 'Shared notes as a grid of coloured cards, pinned first, then the most recently edited. Tap a card to edit it; tick a checkbox on a card to change it in place. Wide screens have a New note button; on a phone the + makes one.',
    routes: ['/notes'],
    owns: SRC,
    reach: [{ goto: '/notes' }, makeNote('seed', 'Shopping {tag}', 'Pick up the parcel\n[ ] stamps\n[x] milk', { color: 'sun' }), { reload: true }],
    states: { default: { about: 'one coloured note with a ticked and an unticked checkbox' } },
    checks: [
      { visible: { role: 'link', name: 'Shopping {tag}', exact: true } },
      { count: { role: 'checkbox', name: 'stamps', exact: true, n: 1 } },
      { attr: { target: { role: 'checkbox', name: 'milk', exact: true }, name: 'aria-checked', equals: 'true' } },
      { attr: { target: { role: 'checkbox', name: 'stamps', exact: true }, name: 'aria-checked', equals: 'false' } },
      { visible: { role: 'button', name: 'New note', exact: true }, layouts: wide },
    ],
    flows: [
      {
        name: 'creates a note, edits it, ticks a checkbox, and sees it in the grid',
        ops: [
          { goto: '/notes' },
          ...newNoteFromScreen,
          { url: '/notes/*' },
          { fill: { role: 'textbox', name: 'Note title', value: 'Dentist {tag}' }, undo: [{ do: { name: 'notes.removeTitled', args: { titles: ['Dentist {tag}', 'Dentist {tag} (moved)'] } } }] },
          { fill: { role: 'textbox', name: 'Note text', value: 'Call before Friday\n[ ] book the slot' } },
          { visible: saved },
          { tap: { role: 'button', name: 'Sun' } },
          { attr: { target: { role: 'button', name: 'Sun' }, name: 'aria-pressed', equals: 'true' } },
          // edit: rename, then the grid shows the new title
          { fill: { role: 'textbox', name: 'Note title', value: 'Dentist {tag} (moved)' } },
          { visible: saved },
          ...backToGrid,
          { visible: { role: 'link', name: 'Dentist {tag} (moved)', exact: true } },
          { count: { role: 'link', name: 'Dentist {tag}', exact: true, n: 0 } },
          // tick the checkbox on the card: it stays ticked after a reload
          { tap: { role: 'checkbox', name: 'book the slot', exact: true } },
          { attr: { target: { role: 'checkbox', name: 'book the slot', exact: true }, name: 'aria-checked', equals: 'true' } },
          { reload: true },
          { attr: { target: { role: 'checkbox', name: 'book the slot', exact: true }, name: 'aria-checked', equals: 'true' } },
        ],
      },
      {
        name: 'a tapped card opens its note',
        layouts: phone,
        ops: [
          makeNote('n', 'Open me {tag}', 'Some text'),
          { goto: '/notes' },
          { tap: { role: 'link', name: 'Open me {tag}', exact: true } },
          { url: '/notes/*' },
          { value: { target: { role: 'textbox', name: 'Note title' }, equals: 'Open me {tag}' } },
          { value: { target: { role: 'textbox', name: 'Note text' }, equals: 'Some text' } },
        ],
      },
      {
        name: 'a link in a note is a link',
        layouts: phone,
        ops: [
          makeNote('n', 'Links {tag}', 'Read https://example.test/page now'),
          { goto: '/notes' },
          { attr: { target: { role: 'link', name: 'https://example.test/page', exact: true }, name: 'href', equals: 'https://example.test/page' } },
        ],
      },
      {
        name: 'a note left empty is dropped when you leave it',
        layouts: phone,
        ops: [
          { api: { path: '/api/notes', as: 'before' } },
          { goto: '/notes' },
          ...newNoteFromScreen,
          { url: '/notes/*' },
          { visible: { role: 'textbox', name: 'Note title' } },
          ...backToGrid,
          { sleep: 600 },
          { api: { path: '/api/notes', as: 'after' } },
          { compare: { a: '{after.notes.length}', op: '==', b: '{before.notes.length}' } },
        ],
      },
    ],
  },
  {
    id: 'notes.editor',
    title: 'Note editor',
    description: 'One note: a title, free text that grows with what you type (start a line with [ ] for a checkbox or - for a bullet), the colour swatches, Pin, and Delete. Everything saves by itself 600 ms after the last key; the save line says Saving…, Saved or Not saved with Try again. Who last edited it and when sits below.',
    routes: ['/notes/:id'],
    owns: SRC,
    reach: [{ goto: '/notes' }, makeNote('n', 'Editor {tag}', 'First line'), { goto: '/notes/{n.note.id}' }],
    states: { default: { about: 'a plain note with a title and one line' } },
    checks: [
      { value: { target: { role: 'textbox', name: 'Note title' }, equals: 'Editor {tag}' } },
      { value: { target: { role: 'textbox', name: 'Note text' }, equals: 'First line' } },
      { count: { role: 'button', name: '/^(Plain|Sun|Mint|Sky|Rose|Lilac)$/', n: 6 } },
      { attr: { target: { role: 'button', name: 'Plain', exact: true }, name: 'aria-pressed', equals: 'true' } },
      { visible: { role: 'button', name: 'Pin to top', exact: true } },
      { visible: { role: 'button', name: 'Delete note', exact: true } },
    ],
    flows: [
      {
        name: 'typing saves by itself and survives a reload',
        layouts: phone,
        ops: [
          makeNote('n', 'Autosave {tag}', ''),
          { goto: '/notes/{n.note.id}' },
          { fill: { role: 'textbox', name: 'Note text', value: 'Remember the milk' } },
          { visible: saved },
          { reload: true },
          { value: { target: { role: 'textbox', name: 'Note text' }, equals: 'Remember the milk' } },
          { api: { path: '/api/notes', pick: 'notes', where: { title: 'Autosave {tag}', body: 'Remember the milk' }, count: 1 } },
        ],
      },
      {
        name: 'a colour swatch colours the note and is kept',
        layouts: phone,
        ops: [
          makeNote('n', 'Colour {tag}', 'x'),
          { goto: '/notes/{n.note.id}' },
          { tap: { role: 'button', name: 'Mint', exact: true } },
          { attr: { target: { role: 'button', name: 'Mint', exact: true }, name: 'aria-pressed', equals: 'true' } },
          { attr: { target: { role: 'button', name: 'Plain', exact: true }, name: 'aria-pressed', equals: 'false' } },
          { visible: saved },
          { reload: true },
          { attr: { target: { role: 'button', name: 'Mint', exact: true }, name: 'aria-pressed', equals: 'true' } },
          { api: { path: '/api/notes', pick: 'notes', where: { title: 'Colour {tag}', color: 'mint' }, count: 1 } },
        ],
      },
      {
        name: 'a note that does not exist says it is gone',
        layouts: phone,
        ops: [{ goto: '/notes/not-a-note' }, { visible: { text: 'That note is gone' } }, { tap: { role: 'link', name: 'Back to Notes', exact: true } }, { url: '/notes' }],
      },
    ],
  },
  {
    id: 'notes.pin',
    title: 'Pin a note',
    description: 'Pin to top keeps a note first in the grid whatever its age; the same button then reads Unpin. A pinned card shows a pin.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/notes' }, makeNote('n', 'Pin me {tag}', 'x'), { goto: '/notes/{n.note.id}' }, { tap: { role: 'button', name: 'Pin to top', exact: true } }],
    // a repeat of the editor's surface (the editor is scanned): the pin toggle is a touch control, so the phone runs it
    scan: false,
    states: { default: { layouts: phone, functional: false } },
    checks: [{ attr: { target: { role: 'button', name: 'Unpin', exact: true }, name: 'aria-pressed', equals: 'true' } }],
    flows: [
      {
        name: 'a pinned note sorts before a newer one',
        layouts: phone,
        ops: [
          makeNote('a', 'Pin A {tag}', 'older'),
          makeNote('b', 'Pin B {tag}', 'newer'),
          { goto: '/notes' },
          { order: { target: { role: 'link', name: '/^Pin [AB] /' }, attr: 'aria-label', equals: ['Pin B {tag}', 'Pin A {tag}'] } },
          { goto: '/notes/{a.note.id}' },
          { tap: { role: 'button', name: 'Pin to top', exact: true } },
          { visible: saved },
          { attr: { target: { role: 'button', name: 'Unpin', exact: true }, name: 'aria-pressed', equals: 'true' } },
          { goto: '/notes' },
          { order: { target: { role: 'link', name: '/^Pin [AB] /' }, attr: 'aria-label', equals: ['Pin A {tag}', 'Pin B {tag}'] } },
          { goto: '/notes/{a.note.id}' },
          { tap: { role: 'button', name: 'Unpin', exact: true } },
          { visible: saved },
          { visible: { role: 'button', name: 'Pin to top', exact: true } },
        ],
      },
    ],
  },
  {
    id: 'notes.delete',
    title: 'Delete a note',
    description: 'Delete note asks first ("It is removed for everyone in the family"); Cancel keeps it, Delete note archives it, returns to the grid and says Note deleted.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/notes' }, makeNote('n', 'Delete me {tag}', 'x'), { goto: '/notes/{n.note.id}' }, { tap: { role: 'button', name: 'Delete note', exact: true } }],
    states: { default: {} },
    checks: [{ visible: { role: 'dialog', name: 'Delete this note?', exact: true } }, { visible: { text: 'It is removed for everyone in the family' } }],
    flows: [
      {
        name: 'Cancel keeps the note; Delete note removes it',
        layouts: phone,
        ops: [
          makeNote('n', 'Bin {tag}', 'x'),
          { goto: '/notes/{n.note.id}' },
          { tap: { role: 'button', name: 'Delete note', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true } },
          { notVisible: { role: 'dialog', name: 'Delete this note?', exact: true } },
          { api: { path: '/api/notes', pick: 'notes', where: { title: 'Bin {tag}' }, count: 1 } },
          { tap: { role: 'button', name: 'Delete note', exact: true } },
          { tap: { role: 'button', name: 'Delete note', exact: true, in: { role: 'dialog', name: 'Delete this note?', exact: true } } },
          { url: '/notes' },
          { visible: { text: 'Note deleted' } },
          { count: { role: 'link', name: 'Bin {tag}', exact: true, n: 0 } },
          { api: { path: '/api/notes', pick: 'notes', where: { title: 'Bin {tag}' }, count: 0 } },
        ],
      },
    ],
  },
];
