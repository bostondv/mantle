import type { Feature, Op, Target } from 'featuremap';
import { layout } from '../../scripts/lib/layout.ts';

const SRC_OAUTH = ['packages/core/worker/src/front/oauth.tsx', 'packages/core/worker/src/front/views.tsx', 'packages/core/worker/src/oauth/**', 'e2e/features/auth.ts', 'e2e/actions/auth.ts'];
const SRC_APP = ['packages/core/web/src/screens/settings/PairApprove.tsx', 'packages/core/worker/src/auth/**', 'packages/core/worker/src/routes/auth.ts', 'packages/core/worker/src/routes/devices.ts', 'e2e/features/auth.ts', 'e2e/actions/auth.ts'];
const phone = ['phone'];

/** A visit with no session: the cookies are dropped, then the server-rendered pages answer as they do to a stranger. */
const signedOut: Op[] = [{ goto: '/robots.txt' }, { do: { name: 'auth.signOut' } }];
const removeFrame = (name: string): Op => ({ do: { name: 'auth.removeDevices', args: { name } } });
const approve: Target = { role: 'button', name: 'Approve for 1 year', exact: true };

/**
 * A second browser (`frame`, signed out) shows a pairing code at /pair; this browser approves it as a shared frame called `name`.
 * Ends with the frame on Today. The frame is removed again at the end.
 */
export const pairAsFrame = (name: string): Op[] => [
  { open: { as: 'frame', signedIn: false }, undo: [removeFrame(name)] },
  { on: { page: 'frame', ops: [{ goto: '/pair' }, { do: { name: 'auth.readCode', as: 'code' } }] } },
  { goto: '/pair/approve' },
  { fill: { label: 'Frame code', value: '{code}' } },
  { fill: { label: 'Name this frame', value: name } },
  { enabled: approve },
  { tap: approve },
  { visible: { role: 'heading', name: 'Frame approved' } },
  // the frame polls every 3 s, then claims its session
  { on: { page: 'frame', ops: [{ visible: { role: 'heading', name: 'Today' }, timeout: 20_000 }] } },
];

export const auth: Feature[] = [
  {
    id: 'auth.connect-app',
    title: 'Connect an app',
    description: 'An app that signs in with OAuth (Claude, ChatGPT) sends a signed-in adult here: its name and the host it returns to, a choice of Read (selected) or Read, add and change, then Connect or Cancel. Either way the browser goes back to the app. Signed out goes through sign-in and returns.',
    routes: [],
    owns: SRC_OAUTH,
    reach: [{ goto: '/settings' }, { do: { name: 'auth.openConsent', args: { name: 'Sample app' } } }],
    states: { default: { about: 'a signed-in adult asked by an app that wants to read and write' } },
    checks: [
      { visible: { role: 'heading', name: 'Connect Sample app?' } },
      { checked: { role: 'radio', name: 'Read', exact: true } },
      { visible: { role: 'radio', name: 'Read, add and change (never delete)', exact: true } },
      { visible: { role: 'button', name: 'Connect', exact: true } },
      { visible: { role: 'button', name: 'Cancel', exact: true } },
    ],
    flows: [
      {
        name: 'Cancel returns to the app with a refusal',
        layouts: phone,
        ops: [
          { do: { name: 'auth.openConsent', args: { name: 'App {tag}' } } },
          { tap: { role: 'button', name: 'Cancel', exact: true } },
          { do: { name: 'auth.expectDenied' } },
          { visible: { text: '/User-agent/' } },
        ],
      },
    ],
  },
  {
    id: 'auth',
    title: 'Approve a device',
    description: 'For a signed-in phone or laptop: type the six-digit code a new device shows (or arrive from its QR code with the code filled in), choose Phone or laptop (30 days, signed in as you) or Shared frame (named, 1 year), and approve. The new device\'s own code decides which choice starts selected.',
    routes: ['/pair/approve'],
    owns: SRC_APP,
    reach: [{ goto: '/pair/approve' }],
    states: { default: { about: 'a signed-in adult with no code typed yet' } },
    checks: [
      { visible: { role: 'heading', name: 'Approve a device' } },
      { visible: { label: 'Frame code', exact: true } },
      { attr: { target: approve, name: 'disabled', matches: '.*' } },
      { visible: { text: 'Only approve if you\'re standing at this frame and set it up yourself.' } },
    ],
    flows: [
      {
        name: 'a code that is not waiting is refused',
        layouts: phone,
        ops: [
          { goto: '/pair/approve' },
          { fill: { label: 'Frame code', value: '000000' } },
          { visible: { role: 'alert', hasText: 'That code is not waiting for approval' } },
          { attr: { target: approve, name: 'disabled', matches: '.*' } },
          { notVisible: { role: 'radio', name: 'Shared frame', exact: true } },
        ],
      },
      {
        // one frame's code: the choices change the button and the name field, then the QR code link fills the same code in
        name: 'a code from a frame starts on Shared frame; the choices change the button and the name field; the QR code link fills the code in',
        layouts: phone,
        ops: [
          { open: { as: 'frame', signedIn: false } },
          { on: { page: 'frame', ops: [{ goto: '/pair' }, { do: { name: 'auth.readCode', as: 'code' } }] } },
          { goto: '/pair/approve' },
          { fill: { label: 'Frame code', value: '{code}' } },
          { checked: { role: 'radio', name: 'Shared frame', exact: true } },
          { visible: { label: 'Name this frame', exact: true } },
          { enabled: approve },
          { tap: { role: 'radio', name: '/^Phone or laptop for /' } },
          { visible: { role: 'button', name: 'Approve for 30 days', exact: true } },
          { notVisible: { label: 'Name this frame', exact: true } },
          { visible: { text: 'Only approve if the device is yours' } },
          { tap: { role: 'radio', name: 'Shared frame', exact: true } },
          { fill: { label: 'Name this frame', value: '' } },
          { attr: { target: approve, name: 'disabled', matches: '.*' } },
          { visible: { text: 'Device' } },
          { visible: { text: 'Near' } },
          { visible: { text: 'Requested' } },
          { goto: '/pair/approve?code={code}' },
          { value: { target: { label: 'Frame code', exact: true }, equals: '{code}' } },
          { visible: { role: 'radio', name: 'Shared frame', exact: true } },
        ],
      },
    ],
  },
  {
    id: 'auth.signup',
    title: 'Sign-up page',
    description: 'The Sign up tab beside Sign in, at its own address (/signup), where sign-up is open: Continue with Google or an email code starts a household. An address that already has one signs in. Where sign-up is closed, and on the self-hosted app, /signup goes to /signin.',
    routes: [],
    owns: SRC_APP,
    reach: [...signedOut, { goto: '/signup' }],
    states: { default: { about: 'signed out: start a household with an email address' } },
    // only the hosted entry offers sign-up: the self-hosted app sends /signup to the sign-in page
    checks: layout.isCloud ? [
      { visible: { role: 'heading', name: 'Start your household' } },
      { visible: { role: 'button', name: 'Email me a code', exact: true } },
      { notVisible: { role: 'link', name: 'Use another signed-in device', exact: true } },
    ] : [
      { url: '/signin' },
      { notVisible: { role: 'heading', name: 'Start your household' } },
    ],
    flows: !layout.isCloud ? [] : [
      {
        name: 'Sign in and Sign up are a tap apart',
        layouts: phone,
        ops: [
          ...signedOut,
          { goto: '/signin' },
          { tap: { role: 'link', name: 'Sign up', exact: true } },
          { url: '/signup' },
          { visible: { role: 'heading', name: 'Start your household' } },
          { tap: { role: 'link', name: 'Sign in', exact: true } },
          { url: '/signin' },
        ],
      },
    ],
  },
  {
    id: 'auth.signin',
    title: 'Sign-in page',
    description: 'The page a signed-out visitor gets (server-rendered, no app code): Continue with Google (production), Sign in as <adult> (local development only), and Use another signed-in device. It carries the page you were going to through sign-in. Before the household exists it only says so.',
    routes: [],
    owns: SRC_APP,
    reach: [...signedOut, { goto: '/signin' }],
    states: { default: { about: 'signed out, local development: one button per adult who can sign in' } },
    checks: [
      { visible: { role: 'heading', name: 'Sign in to Mantle' } },
      { count: { role: 'button', name: '/^Sign in as /', n: 2 } },
      { visible: { role: 'link', name: 'Use another signed-in device', exact: true } },
      // the hosted entry runs with sign-up open: anyone may start a household, so the page does not call itself private
      { notVisible: { text: 'Private site. Only family members can sign in.' } },
    ],
    flows: [
      {
        name: 'Sign in as Morgan lands on Today',
        layouts: phone,
        ops: [...signedOut, { goto: '/signin' }, { tap: { role: 'button', name: 'Sign in as Morgan', exact: true } }, { visible: { role: 'heading', name: 'Today' } }, { url: '/' }],
      },
      {
        name: 'a signed-out visit to a page goes to sign-in and back to that page',
        layouts: phone,
        ops: [
          ...signedOut,
          { goto: '/lists/costco' },
          { url: '/signin?next=*' },
          { tap: { role: 'button', name: 'Sign in as Jamie', exact: true } },
          { url: '/lists/costco' },
          { attr: { target: { role: 'link', name: '/^Costco/', in: { role: 'navigation', name: 'Lists', exact: true } }, name: 'aria-current', equals: 'page' } },
        ],
      },
      {
        name: 'a signed-out visit to a shared recipe link signs in and goes straight to reading the recipe into a draft',
        layouts: phone,
        ops: [
          ...signedOut,
          { goto: '/recipes/add?url=' + encodeURIComponent('https://www.example-recipes.test/chili') },
          { url: '/signin?next=*' },
          { tap: { role: 'button', name: 'Sign in as Morgan', exact: true } },
          // a recipe link imports without a tap (see recipes 17): signing in lands on its draft
          { url: '/drafts/*' },
          { visible: { css: '[aria-label="Ingredient check"]' } },
        ],
      },
    ],
  },
  {
    id: 'auth.signin-device',
    title: 'Sign in from another signed-in device',
    description: 'Use another signed-in device (/signin/device): this phone or laptop shows a code and QR code; a signed-in phone approves it as Phone or laptop and this one is signed in for 30 days. Back to sign-in returns. A signed-in browser has no use for the page.',
    routes: [],
    owns: SRC_APP,
    reach: [...signedOut, { goto: '/signin' }, { tap: { role: 'link', name: 'Use another signed-in device', exact: true } }],
    states: { default: {} },
    checks: [
      { visible: { role: 'heading', name: 'Sign in on this device' } },
      { text: 'Expires in' },
      { text: 'Waiting for approval' },
      { visible: { role: 'link', name: 'Back to sign-in', exact: true } },
      { url: '/signin/device' },
      { count: { css: '#pair-code', n: 1 } },
    ],
    flows: [
      {
        name: 'signs in from another device as a phone: the new device shows a code, a signed-in phone approves it, and the new device reaches Today',
        layouts: phone,
        ops: [
          { do: { name: 'auth.now', as: 'startedAt' }, undo: [{ do: { name: 'auth.removePhonesSince', args: { since: '{startedAt}' } } }] },
          { open: { as: 'newdev', signedIn: false } },
          {
            on: {
              page: 'newdev',
              ops: [
                { goto: '/signin' },
                { tap: { role: 'link', name: 'Use another signed-in device', exact: true } },
                { visible: { role: 'heading', name: 'Sign in on this device' } },
                { do: { name: 'auth.readCode', as: 'code' } },
              ],
            },
          },
          { goto: '/pair/approve' },
          { fill: { label: 'Frame code', value: '{code}' } },
          // a code from /signin starts on "Phone or laptop for Morgan"
          { checked: { role: 'radio', name: 'Phone or laptop for Morgan', exact: true } },
          { tap: { role: 'button', name: 'Approve for 30 days', exact: true } },
          { visible: { role: 'heading', name: 'Device approved' } },
          { on: { page: 'newdev', ops: [{ visible: { role: 'heading', name: 'Today' }, timeout: 20_000 }] } },
        ],
      },
      {
        // Back to sign-in returns to the sign-in page; once signed in, the page sends the browser away
        name: 'Back to sign-in returns to the sign-in page, and a signed-in browser is sent away from the page',
        layouts: phone,
        ops: [
          ...signedOut,
          { goto: '/signin/device' },
          { tap: { role: 'link', name: 'Back to sign-in', exact: true } },
          { url: '/signin' },
          { visible: { role: 'heading', name: 'Sign in to Mantle' } },
          { tap: { role: 'button', name: 'Sign in as Morgan', exact: true } },
          { visible: { role: 'heading', name: 'Today' } },
          { goto: '/signin/device' },
          { url: '/' },
          { visible: { role: 'heading', name: 'Today' } },
        ],
      },
    ],
  },
  {
    id: 'auth.pair',
    title: 'Set up a frame',
    description: 'The unpaired frame screen (/pair): a six-digit code with a 10-minute timer and a QR code. A signed-in phone approves it at /pair/approve (or by scanning); the frame polls every 3 seconds, then claims a one-year session and shows Today. A signed-in browser that opens /pair is sent to the approve page.',
    routes: [],
    owns: SRC_APP,
    reach: [...signedOut, { goto: '/pair' }],
    states: { default: { about: 'an unpaired frame showing its code' } },
    checks: [
      { visible: { role: 'heading', name: 'Set up this frame' } },
      { text: 'Expires in' },
      { text: 'Waiting for approval' },
      { count: { css: '#pair-code', n: 1 } },
      { text: 'Private family dashboard. Nothing is shown until this device is approved.' },
    ],
    flows: [
      {
        // a signed-in browser approves the code; the same browser opening /pair then goes to the approve page
        name: 'a second browser shows a code, a signed-in browser approves it, and the second browser reaches Today; the approving browser opening /pair goes to the approve page',
        ops: [
          ...pairAsFrame('Frame {tag}'),
          { on: { page: 'frame', ops: [{ url: '/' }] } },
          { goto: '/pair' },
          { url: '/pair/approve' },
          { visible: { role: 'heading', name: 'Approve a device' } },
        ],
      },
    ],
  },
  {
    id: 'auth.link',
    title: 'One-time sign-in link',
    description: 'Locked-out recovery: npm run signin-link prints a link valid for 10 minutes that works once. Opening it shows "Sign in as <name>" (a POST, so link previewers cannot use it up); a dead link says it cannot be used.',
    routes: [],
    owns: SRC_APP,
    reach: [...signedOut, { goto: '/signin/link?t=' + '0'.repeat(64) }],
    states: { default: { about: 'a link that does not exist' } },
    checks: [
      { visible: { role: 'heading', name: 'This link can\'t be used' } },
      { text: 'It has expired or was already used' },
      { count: { role: 'button', name: '/^Sign in as /', n: 0 } },
    ],
    flows: [
      {
        name: 'a badly formed link is refused, even to a signed-in browser',
        layouts: phone,
        ops: [
          { goto: '/signin/link?t=nope' },
          { visible: { role: 'heading', name: 'This link can\'t be used' } },
          { count: { role: 'button', name: '/^Sign in as /', n: 0 } },
        ],
      },
    ],
  },
];
