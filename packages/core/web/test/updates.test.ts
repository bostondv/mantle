// When a frame reloads onto a new build (device/updates.ts). Run with: pnpm run test:scripts
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

const OLD = '/assets/index-old.js';
const NEW = '/assets/index-new.js';

class El {
  isContentEditable = false;
}
class Input extends El {}
class TextArea extends El {}

let reloads = 0;
let live = NEW;
let active: El | null = null;
let dialog = false;
const stored = new Map<string, string>();
const win = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false, addEventListener() {} }) });
const doc = Object.assign(new EventTarget(), {
  scripts: [{ src: `http://localhost${OLD}` }],
  documentElement: { dataset: {} },
  visibilityState: 'visible',
  hidden: false,
  querySelector: () => (dialog ? {} : null),
});
Object.defineProperty(doc, 'activeElement', { get: () => active });
const nav = { onLine: true };
Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
Object.assign(globalThis, {
  window: win,
  document: doc,
  location: { pathname: '/', search: '', origin: 'http://localhost', href: 'http://localhost/', reload: () => reloads++ },
  sessionStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) },
  HTMLElement: El,
  HTMLInputElement: Input,
  HTMLTextAreaElement: TextArea,
  fetch: async () => new Response(`<script src="${live}"></script>`),
});

// clock.ts starts a ticker on import, which would keep the test process alive
const realInterval = globalThis.setInterval;
globalThis.setInterval = ((fn: () => void, ms?: number) => realInterval(fn, ms).unref()) as typeof setInterval;
const { FRAME_QUIET_MS, startUpdateChecks } = await import('../src/device/updates.ts');
const { session } = await import('../src/layout.ts');
const { current, match } = await import('../src/router.ts');
const { idle } = await import('../src/device/settings.ts');
const { online, trackWrite } = await import('../src/net.ts');

globalThis.setInterval = realInterval;

const flush = () => new Promise((r) => setImmediate(r));
/** Advances the fake clock a second at a time, letting each fetch settle. */
async function wait(ms: number) {
  for (let t = 0; t < ms; t += 1000) {
    mock.timers.tick(1000);
    await flush();
  }
}
const CHECK_MS = 5 * 60_000;
const touch = () => win.dispatchEvent(new Event('pointerdown'));
/** Runs up to the first build check with somebody touching the screen right before it, so the new build is left waiting. */
async function staleWhileUsed() {
  await wait(CHECK_MS - 1000);
  touch();
  await wait(1000);
  assert.equal(reloads, 0);
}

describe('frame reload onto a new build', () => {
  let stop: (() => void) | undefined;
  const start = (kind: 'frame' | 'browser' = 'frame') => {
    session.value = { kind } as NonNullable<typeof session.value>;
    stop = startUpdateChecks();
  };

  beforeEach(() => {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
    reloads = 0;
    live = NEW;
    active = null;
    dialog = false;
    nav.onLine = true;
    online.value = true;
    stored.clear();
    idle.value = { dim: false, saver: false, off: false };
    current.value = match('/');
  });
  afterEach(() => {
    stop?.();
    mock.timers.reset();
  });

  it('reloads after 60s without interaction, with every idle stage off', async () => {
    start();
    await staleWhileUsed();
    await wait(FRAME_QUIET_MS - 2000);
    assert.equal(reloads, 0);
    await wait(1000);
    assert.equal(reloads, 1);
  });

  for (const type of ['pointerdown', 'pointermove', 'touchstart', 'keydown', 'scroll', 'framewake']) {
    it(`${type} restarts the 60s`, async () => {
      start();
      await staleWhileUsed();
      await wait(40_000);
      win.dispatchEvent(new Event(type));
      await wait(FRAME_QUIET_MS - 1000);
      assert.equal(reloads, 0);
      await wait(1000);
      assert.equal(reloads, 1);
    });
  }

  it('reloads at once when an idle stage is on', async () => {
    start();
    await staleWhileUsed();
    idle.value = { dim: false, saver: true, off: false };
    assert.equal(reloads, 1);
  });

  const blockers: [string, () => void | (() => void)][] = [
    ['an open dialog', () => ((dialog = true), () => (dialog = false))],
    ['a focused input', () => ((active = new Input()), () => (active = null))],
    ['a focused textarea', () => ((active = new TextArea()), () => (active = null))],
    ['a contenteditable', () => ((active = Object.assign(new El(), { isContentEditable: true })), () => (active = null))],
    ['cook mode', () => ((current.value = match('/recipes/r1/cook')), () => (current.value = match('/')))],
    ['being offline', () => ((online.value = false), () => (online.value = true))],
    [
      'a pending write',
      () => {
        let done = () => {};
        void trackWrite(() => new Promise<void>((r) => (done = r)));
        return () => done();
      },
    ],
  ];
  for (const [name, block] of blockers) {
    it(`${name} blocks the reload until it ends, idle or not`, async () => {
      start();
      const unblock = block();
      await wait(CHECK_MS + FRAME_QUIET_MS);
      idle.value = { dim: true, saver: false, off: false };
      assert.equal(reloads, 0);
      unblock?.();
      await wait(2000);
      assert.equal(reloads, 1);
    });
  }

  it('does not reload when the build is unchanged', async () => {
    live = OLD;
    start();
    await wait(CHECK_MS * 3);
    assert.equal(reloads, 0);
  });

  it('does not reload again for the same build right after the old shell comes back', async () => {
    start();
    await wait(CHECK_MS);
    assert.equal(reloads, 1);
    // the reload served the cached shell: the page starts over with the same entry and the same sessionStorage
    stop?.();
    start();
    await wait(CHECK_MS * 3);
    assert.equal(reloads, 1);
    // a later deploy is another build
    live = '/assets/index-newer.js';
    await wait(CHECK_MS);
    assert.equal(reloads, 2);
  });

  it('leaves other devices alone', async () => {
    dialog = true;
    start('browser');
    await wait(CHECK_MS * 2);
    assert.equal(reloads, 0);
  });
});
