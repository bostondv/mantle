import { signal } from '@preact/signals';

/** Whether the global Add menu is open. Open it from anywhere with `openAddMenu()`. */
export const addMenuOpen = signal(false);
export const openAddMenu = () => {
  addMenuOpen.value = true;
};
export const closeAddMenu = () => {
  addMenuOpen.value = false;
};
