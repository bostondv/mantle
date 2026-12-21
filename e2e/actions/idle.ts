import { expect } from '@playwright/test';
import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `idle` area, used from feature data as { do: { name: 'idle.<name>', args, as } }. Names must start with "idle.". */
export const actions: Record<string, AdapterAction> = {
  /** The screensaver crossfades to another photo within 15 s (the cycle is 10 s): the src of the top layer changes. */
  'idle.photoChanges': async ({ page }) => {
    const top = () => page.evaluate(() => Array.from(document.querySelectorAll('img')).find((i) => /(^|_)top(_|$)/.test(i.className))?.getAttribute('src') ?? '');
    const first = await top();
    expect(first, 'a top photo is showing').not.toBe('');
    await expect.poll(top, { timeout: 15_000, message: 'the screensaver moved on to the next photo' }).not.toBe(first);
  },
};
