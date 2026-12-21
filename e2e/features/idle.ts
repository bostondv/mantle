import type { Feature, Op } from 'featuremap';

const SAVER_SRC = ['packages/core/web/src/screens/photos/Screensaver.tsx', 'packages/core/web/src/screens/photos/Screensaver.module.css', 'e2e/features/idle.ts', 'e2e/actions/idle.ts'];
const DEVICE_SRC = ['packages/core/web/src/device/**', 'packages/core/worker/src/routes/devices.ts', 'e2e/features/idle.ts'];
const wide = ['tablet'];
const settings = (body: Record<string, unknown>): Op => ({ api: { method: 'PATCH', path: '/api/devices/me/settings', body } });
/** the frame's defaults (dim 5, screensaver 1, off 10, no schedule, full brightness), put back after a flow changed them */
const DEFAULTS = { dim_minutes: 5, screensaver_minutes: 1, off_minutes: 10, sleep_from: null, sleep_to: null, brightness: 100 };
const wake = { role: 'button', name: 'Wake the screen' } as const;

export const idle: Feature[] = [
  {
    id: 'screensaver',
    title: 'Screensaver and sleep',
    description:
      'Full-screen photos with a crossfade every 10 s, the app clock, date and weather, and no chrome (/screensaver). Tap or Enter anywhere wakes it back to Today. It starts by itself on the wall frame after the idle time; the rail\'s Sleep item starts it by hand.',
    routes: ['/screensaver'],
    owns: SAVER_SRC,
    reach: [{ goto: '/screensaver' }],
    states: { default: { about: 'photos, the clock at 3:20 PM and the weather' } },
    checks: [{ visible: wake }, { count: { role: 'navigation', name: 'Main', n: 0 } }, { count: { css: 'header', n: 0 } }, { count: { css: 'img', min: 1 } }, { text: '/3:20\\s*PM/' }],
    // the screensaver is the wall frame's (a tablet-size screen); a phone reaches it only by URL, and its phone CSS is scanned in the default state
    flows: [
      {
        name: 'a tap or Enter on the screen wakes to Today',
        about: 'no rail, tab bar or top bar; the clock and date show; Enter on the focused screen and a tap anywhere both go to Today',
        layouts: wide,
        ops: [
          { goto: '/screensaver' },
          { wait: wake },
          { text: 'Monday, October 12' },
          { press: { key: 'Enter', on: wake } },
          { url: '/' },
          { goto: '/screensaver' },
          { wait: wake },
          { tap: wake },
          { url: '/' },
          { visible: { role: 'navigation', name: 'Main' } },
        ],
      },
      {
        name: 'photos cycle',
        about: 'every 10 seconds the next photo fades in (two stacked layers), so the visible photo changes',
        timeout: 90_000,
        layouts: wide,
        ops: [
          { goto: '/screensaver' },
          { wait: wake },
          { count: { css: 'img', min: 2 } },
          { do: { name: 'idle.photoChanges' } },
        ],
      },
    ],
  },
  {
    id: 'screensaver.sleep',
    title: 'Sleep item on the rail',
    description: 'Wide screens: the Sleep item at the bottom of the nav rail starts the screensaver by hand.',
    routes: [],
    layouts: ['tablet'],
    owns: ['packages/core/web/src/shell/Rail.tsx', 'e2e/features/idle.ts'],
    reach: [{ goto: '/' }],
    states: { default: {} },
    checks: [{ visible: { role: 'link', name: 'Sleep', exact: true } }],
    flows: [{ name: 'sleep starts the screensaver', ops: [{ goto: '/' }, { tap: { role: 'link', name: 'Sleep', exact: true } }, { url: '/screensaver' }, { visible: wake }, { count: { role: 'navigation', name: 'Main', n: 0 } }] }],
  },
  {
    id: 'screensaver.idle',
    title: 'Idle stages on the frame',
    description:
      'Wall frame only: after no touch for the configured minutes (device settings: screensaver 1, dim 5, off 10 by default, 0 = never) the frame goes to /screensaver, then dims, then turns the screen off (FrameKiosk.sleepScreen, or brightness 0 with a black overlay). The first touch only wakes (it never clicks through) and returns to where it was. Cook mode holds every stage off. HEADLESS LIMITS: the timers use the real clock (minimum one minute, checked every 5 s), so the screensaver flows really wait about a minute; dim and off need the Android bridge or minutes of waiting and are not tested; a phone or laptop gets none of this.',
    routes: [],
    layouts: wide,
    owns: DEVICE_SRC,
    scan: false,
    reach: [{ goto: '/' }],
    states: { default: { about: 'a paired frame on Today', session: 'frame' } },
    checks: [{ api: { path: '/api/devices/me/settings', status: 200 } }, { visible: { role: 'navigation', name: 'Main' } }],
    flows: [
      {
        // one run: cook mode holds the screensaver off while the frame stays on the recipe, then on Today the screensaver starts after
        // the idle minute and a touch wakes it back to Today without clicking through
        name: 'cook mode holds the screensaver off; on Today it starts after a minute and a touch returns',
        about: 'with only the screensaver stage on: on a recipe\'s cook screen the idle timer keeps being reset, so the frame stays on the recipe; leaving it, the screensaver starts after the idle minute, and a touch wakes it back to Today',
        state: 'default',
        timeout: 240_000,
        tags: ['slow'],
        ops: [
          settings({ screensaver_minutes: 1, dim_minutes: 0, off_minutes: 0 }),
          { goto: '/recipes/{cookRecipe}/cook' },
          { sleep: 70_000 },
          { url: '/^\\/recipes\\/[^/]+\\/cook/' },
          { goto: '/' },
          { visible: { role: 'region', name: 'Now' } },
          { sleep: 58_000 },
          { url: '/screensaver' },
          { visible: wake },
          { tap: { css: 'div[role="presentation"]' } },
          { url: '/' },
          { visible: { role: 'region', name: 'Now' } },
        ],
        cleanup: [settings(DEFAULTS)],
      },
      {
        name: 'brightness setting dims the screen',
        about: 'the brightness setting is a dark overlay over every screen; 100 removes it',
        state: 'default',
        ops: [
          settings({ brightness: 50 }),
          { goto: '/' },
          { count: { css: 'div[aria-hidden="true"][style*="rgba(30, 27, 24"]', n: 1 } },
          settings({ brightness: 100 }),
          { reload: true },
          { count: { css: 'div[aria-hidden="true"][style*="rgba(30, 27, 24"]', n: 0 } },
        ],
        cleanup: [settings(DEFAULTS)],
      },
      {
        name: 'sleep schedule blacks the screen out and a tap wakes it for a minute',
        about: 'inside the schedule window (around the fixed 3:20 PM) a full-screen overlay covers the app; a touch removes it (the frame stays awake for 60 s)',
        state: 'default',
        ops: [
          settings({ sleep_from: '15:00', sleep_to: '16:00' }),
          { goto: '/' },
          { count: { css: 'div[role="presentation"]', n: 1 } },
          { tap: { css: 'div[role="presentation"]' } },
          { count: { css: 'div[role="presentation"]', n: 0 } },
        ],
        cleanup: [settings(DEFAULTS)],
      },
    ],
  },
];
