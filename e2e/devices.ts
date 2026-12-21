import { devices } from '@playwright/test';
import { chrome113Launch } from '../scripts/chrome113.ts';

/**
 * The e2e devices, in ONE place: the Playwright projects (playwright.config.ts) and the feature map's adapter (featuremap.adapter.ts)
 * both read them. Tablet runs the wall frame's engine, Chrome 113 (see scripts/chrome113.ts).
 */
export const DEVICES = {
  phone: { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, browserName: 'webkit' as const },
  tablet: { browserName: 'chromium' as const, viewport: { width: 1280, height: 800 }, hasTouch: true, ...chrome113Launch() },
};
export type DeviceName = keyof typeof DEVICES;
