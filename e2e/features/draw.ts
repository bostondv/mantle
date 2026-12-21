import type { Feature, Op, Step, Target } from 'featuremap';

const SRC = ['packages/core/web/src/screens/draw/**', 'packages/core/worker/src/routes/drawings.ts', 'e2e/features/draw.ts', 'e2e/actions/draw.ts'];
const phone = ['phone'];
const wide = ['tablet'];
const canvas: Target = { css: 'canvas' };

/** One diagonal stroke across the canvas with the mouse. */
const stroke: Op[] = [
  { pointer: { action: 'down', at: canvas, offset: { x: 0.2, y: 0.3 } } },
  { pointer: { action: 'move', at: canvas, offset: { x: 0.6, y: 0.5 }, steps: 20 } },
  { pointer: { action: 'move', at: canvas, offset: { x: 0.8, y: 0.8 }, steps: 20 } },
  { pointer: { action: 'up' } },
];
/** A drawing saved through the API, deleted again at the end. */
const seedDrawing = (as: string): Step => ({ do: { name: 'draw.seed', as }, undo: [{ api: { method: 'DELETE', path: `/api/drawings/{${as}}` } }] });
/** Drawings made on the screen are removed again at the end. */
const watchDrawings: Step = { do: { name: 'draw.snapshot', as: 'before' }, undo: [{ do: { name: 'draw.removeSince', args: { before: '{before}' } } }] };
/** A new drawing from the gallery: the toolbar button on wide screens (the first of two while the gallery is empty), the tab bar's + and its Drawing tile on a phone. */
const newDrawing: Step[] = [
  { tap: { role: 'button', name: 'New drawing', exact: true, nth: 0 }, layouts: wide },
  { tap: { role: 'button', name: 'Add', exact: true }, layouts: phone },
  { tap: { role: 'button', name: '/^Drawing/' }, layouts: phone },
];
const tool = (name: string): Target => ({ role: 'button', name, exact: true });

export const draw: Feature[] = [
  {
    id: 'draw',
    title: 'Draw',
    description: 'A full-screen canvas with big colour and brush-size buttons, an eraser, Undo, Redo, Clear and Save. Strokes are kept as points so the picture repaints at any size. Close asks before leaving an unsaved picture.',
    routes: ['/draw'],
    owns: SRC,
    reach: [{ goto: '/draw' }],
    states: { default: { about: 'a blank canvas: red, medium brush' } },
    checks: [
      { visible: canvas },
      { count: { role: 'button', name: '/^(Red|Orange|Yellow|Green|Blue|Purple|Pink|Black)$/', n: 8 } },
      { attr: { target: tool('Red'), name: 'aria-pressed', equals: 'true' } },
      { attr: { target: tool('Medium'), name: 'aria-pressed', equals: 'true' } },
      { attr: { target: tool('Undo'), name: 'disabled', matches: '.*' } },
      { attr: { target: { role: 'button', name: 'Save', exact: true }, name: 'disabled', matches: '.*' } },
    ],
    flows: [
      {
        name: 'draws a stroke, saves it, and sees it in the gallery',
        ops: [
          watchDrawings,
          { goto: '/draw/gallery' },
          ...newDrawing,
          { url: '/draw' },
          { visible: canvas },
          ...stroke,
          { tap: { role: 'button', name: 'Save', exact: true } },
          { url: '/draw/gallery' },
          { visible: { role: 'button', name: '/^Drawing from /', nth: 0 } },
          // the saved PNG is served to the signed-in page
          { api: { path: '/api/drawings', as: 'd' } },
          { api: { path: '/api/drawings/{d.drawings.0.id}/image', status: 200, contentType: 'image/png' } },
          { api: { path: '/api/drawings', pick: 'drawings', min: 1 } },
        ],
      },
      {
        name: 'a stroke turns on Undo, Clear and Save; Undo and Redo walk through it',
        layouts: phone,
        ops: [
          { goto: '/draw' },
          ...stroke,
          { enabled: tool('Undo') },
          { visible: { role: 'button', name: 'Save', exact: true } },
          { tap: tool('Undo') },
          { enabled: tool('Redo') },
          { attr: { target: tool('Clear'), name: 'disabled', matches: '.*' } },
          { tap: tool('Redo') },
          { enabled: tool('Clear') },
        ],
      },
      {
        name: 'Clear asks first; Keep it leaves the stroke, Clear empties the canvas',
        layouts: phone,
        ops: [
          { goto: '/draw' },
          ...stroke,
          { tap: tool('Clear') },
          { visible: { role: 'dialog', name: 'Clear the drawing?', exact: true } },
          { tap: { role: 'button', name: 'Keep it', exact: true } },
          { notVisible: { role: 'dialog', name: 'Clear the drawing?', exact: true } },
          { enabled: tool('Clear') },
          { tap: tool('Clear') },
          { tap: { role: 'button', name: 'Clear', exact: true, in: { role: 'dialog', name: 'Clear the drawing?', exact: true } } },
          { attr: { target: tool('Clear'), name: 'disabled', matches: '.*' } },
          { attr: { target: { role: 'button', name: 'Save', exact: true }, name: 'disabled', matches: '.*' } },
        ],
      },
      {
        name: 'Close leaves at once when blank and asks before leaving a drawing',
        layouts: phone,
        ops: [
          { goto: '/draw' },
          { tap: tool('Close') },
          { url: '/draw/gallery' },
          { goto: '/draw' },
          ...stroke,
          { tap: tool('Close') },
          { visible: { role: 'dialog', name: 'Leave without saving?', exact: true } },
          { tap: { role: 'button', name: 'Keep drawing', exact: true } },
          { url: '/draw' },
          { tap: tool('Close') },
          { tap: { role: 'button', name: 'Leave', exact: true, in: { role: 'dialog', name: 'Leave without saving?', exact: true } } },
          { url: '/draw/gallery' },
        ],
      },
    ],
  },
  {
    id: 'draw.tools',
    title: 'Colours, brush sizes and eraser',
    description: 'Eight colours and three brush sizes (Thin, Medium, Thick), one of each selected at a time; the Eraser paints paper and turns off the colour while it is on.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/draw' }],
    // a repeat of the canvas surface (the draw screen is scanned): the tool buttons are touch controls, so the phone runs them
    scan: false,
    states: { default: { layouts: phone, functional: false } },
    checks: [
      { count: { role: 'button', name: '/^(Thin|Medium|Thick|Eraser)$/', n: 4 } },
      { visible: { role: 'group', name: 'Colours' } },
      { visible: { role: 'group', name: 'Brush size' } },
    ],
    flows: [
      {
        name: 'one colour and one size are selected at a time; the eraser turns the colour off',
        layouts: phone,
        ops: [
          { goto: '/draw' },
          { tap: tool('Blue') },
          { attr: { target: tool('Blue'), name: 'aria-pressed', equals: 'true' } },
          { attr: { target: tool('Red'), name: 'aria-pressed', equals: 'false' } },
          { tap: tool('Thick') },
          { attr: { target: tool('Thick'), name: 'aria-pressed', equals: 'true' } },
          { attr: { target: tool('Medium'), name: 'aria-pressed', equals: 'false' } },
          { tap: tool('Eraser') },
          { attr: { target: tool('Eraser'), name: 'aria-pressed', equals: 'true' } },
          { attr: { target: tool('Blue'), name: 'aria-pressed', equals: 'false' } },
          { tap: tool('Green') },
          { attr: { target: tool('Green'), name: 'aria-pressed', equals: 'true' } },
          { attr: { target: tool('Eraser'), name: 'aria-pressed', equals: 'false' } },
        ],
      },
    ],
  },
  {
    id: 'draw.gallery',
    title: 'Drawings gallery',
    description: 'Saved drawings as thumbnails with their date, newest first, shared with the family. Wide screens have a New drawing button (a phone uses the + menu). Open one to see it large, delete it, or draw on top of it.',
    routes: ['/draw/gallery'],
    owns: SRC,
    reach: [{ goto: '/draw/gallery' }, seedDrawing('dr'), { reload: true }],
    states: { default: { about: 'one saved drawing' } },
    checks: [{ count: { role: 'button', name: '/^Drawing from /', min: 1 } }, { visible: { role: 'button', name: 'New drawing', exact: true }, layouts: wide }],
    flows: [
      {
        name: 'opens a drawing, and Delete asks first',
        layouts: phone,
        ops: [
          seedDrawing('dr'),
          { goto: '/draw/gallery' },
          { tap: { role: 'button', name: '/^Drawing from /', nth: 0 } },
          { visible: { role: 'dialog', name: '/^Drawing from /' } },
          { visible: { role: 'img', name: '/^Drawing from /' } },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: '/^Drawing from /' } } },
          { visible: { role: 'dialog', name: 'Delete this drawing?', exact: true } },
          { tap: { role: 'button', name: 'Cancel', exact: true } },
          { api: { path: '/api/drawings', pick: 'drawings', where: { id: '{dr}' }, count: 1 } },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: '/^Drawing from /' } } },
          { tap: { role: 'button', name: 'Delete', exact: true, in: { role: 'dialog', name: 'Delete this drawing?', exact: true } } },
          { visible: { text: 'Drawing deleted' } },
          { api: { path: '/api/drawings', pick: 'drawings', where: { id: '{dr}' }, count: 0 } },
        ],
      },
      {
        name: 'Draw on this opens the canvas on that drawing, and it can be saved as a new one',
        layouts: phone,
        ops: [
          watchDrawings,
          seedDrawing('dr'),
          { goto: '/draw/gallery' },
          { tap: { role: 'button', name: '/^Drawing from /', nth: 0 } },
          { tap: { role: 'button', name: 'Draw on this', exact: true } },
          { url: '/draw?from=*' },
          { visible: canvas },
          // a saved picture can be saved again without a stroke
          { enabled: { role: 'button', name: 'Save', exact: true } },
          { tap: { role: 'button', name: 'Save', exact: true } },
          { url: '/draw/gallery' },
          { visible: { text: 'Saved to Drawings' } },
        ],
      },
    ],
  },
];
