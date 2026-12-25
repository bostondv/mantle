import type { Feature } from 'featuremap';

const SRC = ['packages/core/web/src/screens/weather/**', 'packages/core/worker/src/routes/weather.ts', 'packages/core/worker/src/providers/open-meteo.ts', 'fixtures/weather.json', 'e2e/features/weather.ts'];
const phone = ['phone'];
/** Local weather is the fixture (fixtures/weather.json): Toronto, Mon 15:20, partly cloudy, rain from 4 PM to 8 PM. */
const hours = { css: '[class*="hrs"] > div' } as const;
const days = { css: '[class*="days"] > div' } as const;

export const weather: Feature[] = [
  {
    id: 'weather',
    title: 'Weather',
    description: 'Now (temperature, condition, high, low, feels like, rain chance, wind, UV), a one-line summary with the rain window, the next 12 hours with a rain-chance bar, and the week ahead. Metric units; the place is set in Settings > Family details.',
    routes: ['/weather'],
    owns: SRC,
    reach: [{ goto: '/weather' }],
    states: { default: { about: 'Toronto, 14°, partly cloudy, rain from 4 PM' } },
    checks: [
      { visible: { text: 'Toronto' } },
      { text: 'High 17° · Low 8° · Feels like 12°' },
      { visible: { text: 'Partly cloudy' } },
      { visible: { text: 'Rain from 4 PM' } },
      { visible: { text: 'Soccer at 4:30 will be wet' } },
      { text: '80%' },
      { text: '18 km/h' },
      { text: '2 Low' },
      { visible: { text: 'Next 12 hours' } },
      { visible: { text: 'This week' } },
      { count: { ...hours, n: 12 } },
      { count: { ...days, n: 7 } },
    ],
    flows: [
      {
        name: 'a failed load says so and Try again recovers',
        layouts: phone,
        ops: [
          // the failure below is a network op: on phone it runs without the service worker (shell.withoutServiceWorker says why)
          { do: { name: 'shell.withoutServiceWorker' } },
          { network: { match: '**/api/weather*', abort: true } },
          { goto: '/weather' },
          { visible: { text: 'Couldn’t load the weather' } },
          { visible: { role: 'button', name: 'Try again', exact: true } },
          // any other API answer makes the app refetch the weather on its own, so the rest of the API stays down until the click
          { network: { match: '/\\/api\\/(?!weather)/', abort: true } },
          // the weather answers a second after Try again, so the button is still on screen to be clicked
          { network: { match: '**/api/weather*', delay: 1000 } },
          { tap: { role: 'button', name: 'Try again', exact: true } },
          { visible: { text: 'Partly cloudy' } },
          { notVisible: { text: 'Couldn’t load the weather' } },
          { network: { match: '/\\/api\\/(?!weather)/', off: true } },
          { network: { match: '**/api/weather*', off: true } },
        ],
      },
    ],
  },
  {
    id: 'weather.hourly',
    title: 'Next 12 hours',
    description: 'One column per hour (Now, then 4 PM, 5 PM...) with the condition icon, the temperature and a bar for the chance of rain; bars at 60% or more are dark and chances of 20% or more are labelled.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/weather' }],
    // a repeat of the weather screen (scanned there): the phone strip scrolls sideways, so the phone checks the hours
    scan: false,
    states: { default: { layouts: phone } },
    checks: [
      { count: { ...hours, n: 12 } },
      { count: { css: '[class*="hrs"] > div:first-child', n: 1 } },
      // the labels of the hours at 20% or more (the Now card's own "80%" stat is outside the strip)
      { count: { text: '/^(80|90|70|55|20)%$/', in: { css: '[class*="hrs"]' }, n: 5 } },
      { count: { css: '[class*="bar"][class*="hi"]', n: 3 } },
    ],
  },
  {
    id: 'weather.daily',
    title: 'This week',
    description: 'Seven days: Today, then the weekday names, each with a condition icon, the high and the low.',
    routes: [],
    owns: SRC,
    reach: [{ goto: '/weather' }],
    // a repeat of the weather screen (scanned there): the week's row is checked on the phone, where its type is smallest
    scan: false,
    states: { default: { layouts: phone } },
    checks: [{ count: { ...days, n: 7 } }, { count: { text: 'Today', exact: true, n: 1 } }, { text: '17°' }],
  },
];
