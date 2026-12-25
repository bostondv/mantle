// Global sheet registry. Each area registers its sheets here as lazy imports (the files live in the area's folder).
// Anything can open one: openSheet('add-event', { date: '2026-10-14' }). <SheetHost/> (App.tsx) renders it.
import { signal } from '@preact/signals';
import { toast } from '@fd/ui';
import type { ComponentType } from 'preact';
import { extraSheets } from './extensions.ts';

export interface SheetProps {
  close: () => void;
  [key: string]: unknown;
}
type SheetLoader = () => Promise<{ default: ComponentType<SheetProps> }>;

export const sheetRegistry = {
  'add-event': () => import('./screens/calendar/sheets/AddEventSheet.tsx'),
  'add-chore': () => import('./screens/chores/sheets/AddChoreSheet.tsx'),
  'add-meal': () => import('./screens/meals/sheets/AddMealSheet.tsx'),
  'shop-week': () => import('./screens/meals/sheets/ShopWeekSheet.tsx'),
  'add-list-item': () => import('./screens/lists/sheets/AddItemSheet.tsx'),
  'add-task': () => import('./screens/lists/sheets/AddTaskSheet.tsx'),
  'list-task': () => import('./screens/lists/sheets/TaskSheet.tsx'),
  'add-recipe': () => import('./screens/recipes/sheets/AddRecipeSheet.tsx'),
  'add-groceries': () => import('./screens/recipes/sheets/AddGroceriesSheet.tsx'),
  'upload-photos': () => import('./screens/photos/sheets/UploadPhotosSheet.tsx'),
} satisfies Record<string, SheetLoader>;

/** The core's sheets (sheetRegistry) and the ones a product added through startApp (extensions.ts). */
export type SheetName = string;

const loaderOf = (name: SheetName): SheetLoader | undefined => (sheetRegistry as Record<string, SheetLoader>)[name] ?? extraSheets()[name];
const allSheetNames = (): SheetName[] => [...Object.keys(sheetRegistry), ...Object.keys(extraSheets())];

export interface OpenSheet {
  name: SheetName;
  props: Record<string, unknown>;
  Component: ComponentType<SheetProps> | null;
}

export const activeSheet = signal<OpenSheet | null>(null);

export function openSheet(name: SheetName, props: Record<string, unknown> = {}) {
  clearTimeout(soon);
  const open: OpenSheet = { name, props, Component: null };
  activeSheet.value = open;
  const load = loaderOf(name);
  if (!load) {
    closeSheet();
    toast("Couldn't open that. Check the connection and try again.", { kind: 'error' });
    return;
  }
  void load().then((m) => {
    if (activeSheet.value === open) activeSheet.value = { ...open, Component: m.default };
  }).catch(() => {
    if (activeSheet.value !== open) return;
    closeSheet();
    toast("Couldn't open that. Check the connection and try again.", { kind: 'error' });
  });
}

/** Fetches a sheet's code ahead of its first open (the module is then cached, so openSheet resolves in a microtask). Safe to call any number of times. */
export function preloadSheet(name: SheetName) {
  void loaderOf(name)?.().catch(() => {});
}

/** Fetches every sheet's code. Called when someone reaches for a sheet (pointer down on +) and once when the app has been idle after load. */
export function preloadSheets() {
  for (const name of allSheetNames()) preloadSheet(name);
}

let soon: ReturnType<typeof setTimeout> | undefined;
/**
 * preloadSheets for the pointer down on +, put off so evaluating the chunks delays neither the Add menu nor, on a slow device, the
 * sheet picked from it: opening a sheet drops it (the tile picked fetches its own code, and the idle preload gets the rest).
 */
export function preloadSheetsSoon() {
  clearTimeout(soon);
  soon = setTimeout(preloadSheets, 600);
}

// Idle preload: a few seconds after load, one chunk at a time, only when the browser has nothing better to do and the connection isn't saving data.
if (typeof window !== 'undefined') {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  const ric = (window as Window & { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  const idle = (fn: () => void) => (ric ? ric.call(window, fn, { timeout: 4000 }) : window.setTimeout(fn, 1500));
  const queue = Object.keys(sheetRegistry).filter((n) => n !== 'upload-photos' && n !== 'add-groceries');
  const next = () => {
    const name = queue.shift();
    if (!name) return;
    preloadSheet(name);
    idle(next);
  };
  const start = () => { if (!conn?.saveData) window.setTimeout(() => idle(next), 2500); };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

export const closeSheet = () => {
  activeSheet.value = null;
};
