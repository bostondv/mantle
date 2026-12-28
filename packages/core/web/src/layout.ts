import { effect, signal } from '@preact/signals';
import type { DemoInfo, MeResponse } from '@fd/shared';

export type Layout = 'phone' | 'wide';

const mq = window.matchMedia('(max-width: 700px)');
const layout = signal<Layout>(mq.matches ? 'phone' : 'wide');
mq.addEventListener('change', (e) => {
  layout.value = e.matches ? 'phone' : 'wide';
});

const colsMq = window.matchMedia('(min-width: 1000px)');
const cols = signal<1 | 2 | 3>(mq.matches ? 1 : colsMq.matches ? 3 : 2);
const syncCols = () => {
  cols.value = mq.matches ? 1 : colsMq.matches ? 3 : 2;
};
mq.addEventListener('change', syncCols);
colsMq.addEventListener('change', syncCols);
/** Today's column count by viewport: 1 on a phone, 2 on a portrait tablet, 3 from 1000 px (landscape tablet, the wall frame). */
export const useColumns = (): 1 | 2 | 3 => cols.value;

const coarseMq = window.matchMedia('(pointer: coarse)');
const coarse = signal(coarseMq.matches);
coarseMq.addEventListener('change', (e) => {
  coarse.value = e.matches;
});
/** True when the main pointer is a finger (phone, tablet, wall frame), whatever the width. Dense mouse-sized controls need a bigger target for it. */
export const useCoarsePointer = (): boolean => coarse.value;

/** The signed-in session (GET /api/auth/me), set once at boot. */
export const session = signal<MeResponse | null>(null);
/** Set when this is a demo household (MeResponse.demo): the shell shows the demo bar, Settings hides what a demo refuses. */
export const demo = signal<DemoInfo | null>(null);
/** True once /api/auth/me and /api/clock have answered (or the saved copy stands in offline). Screens render only after this. */
export const booted = signal(false);
/** Set when boot could not reach the server and there is no saved session to fall back on. */
export const bootError = signal(false);

/** 'phone' below 700 px, else 'wide' (frame, tablet, desktop). One CSS breakpoint, same as the mocks. */
export const useLayout = (): Layout => layout.value;
/** Frame-only pieces (QR hand-offs, screensaver) depend on the session kind, not the width. */
export const useIsFrame = (): boolean => session.value?.kind === 'frame';
export const isFrame = () => session.value?.kind === 'frame';

/** html[data-device='frame'] marks the wall frame for behaviour only (idle stages, QR hand-offs). No CSS may select it: styling follows the viewport. */
export function setDevice(frame: boolean) {
  if (frame) document.documentElement.dataset.device = 'frame';
  else delete document.documentElement.dataset.device;
}
effect(() => {
  // until the session answers, keep whatever the saved boot copy set (no flip to phone density and back on a frame)
  if (session.value) setDevice(session.value.kind === 'frame');
});
