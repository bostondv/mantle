import { expect } from '@playwright/test';
import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `shell` area, used from feature data as { do: { name: 'shell.<name>', args, as } }. Names must start with "shell.". */
export const actions: Record<string, AdapterAction> = {
  /**
   * Stands in for the on-screen keyboard: the visual viewport reports only `height` px (args.height), and says it resized.
   * Without args.height the keyboard goes away again. A field must have focus for the app to treat it as a keyboard.
   */
  'shell.keyboard': async ({ page, args }) => {
    await page.evaluate((height) => {
      const vv = window.visualViewport!;
      if (height) Object.defineProperty(vv, 'height', { configurable: true, get: () => height });
      else delete (vv as unknown as { height?: number }).height;
      vv.dispatchEvent(new Event('resize'));
    }, Number(args.height ?? 0));
  },

  /**
   * The page layout rules on the current route: the document scrolls (main is not its own scroller), nothing scrolls sideways,
   * and a page that opts into fill mode (wide screens only) fills the viewport below the top bar without scrolling the document.
   */
  'shell.layoutShape': async ({ page, args }) => {
    const route = String(args.route ?? page.url());
    // let the route settle first: its content on screen, the web fonts loaded, and two frames of layout after that
    await page.locator('#main').waitFor({ state: 'visible' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const shape = await page.evaluate(() => {
      const main = document.getElementById('main')!;
      const root = document.documentElement;
      const fill = document.querySelector('[data-fill]') !== null && window.innerWidth > 700; // phones ignore fill
      const bottom = main.parentElement!.getBoundingClientRect().bottom;
      return {
        fill,
        mainOverflowY: getComputedStyle(main).overflowY,
        sideways: root.scrollWidth - root.clientWidth,
        docScroll: root.scrollHeight - root.clientHeight,
        fitGap: Math.abs(bottom - window.innerHeight),
      };
    });
    if (shape.fill) {
      expect(shape.docScroll, `${route}: a fill page does not scroll the document`).toBeLessThanOrEqual(1);
      expect(shape.fitGap, `${route}: a fill page's column is exactly the viewport tall`).toBeLessThanOrEqual(1);
    } else {
      expect(shape.mainOverflowY, `${route}: main is not its own scroller`).toMatch(/^(visible|clip)$/);
    }
    expect(shape.sideways, `${route}: no sideways scroll`).toBeLessThanOrEqual(1);
  },

  /**
   * Makes the signed-in household look like a demo: /api/auth/me answers with the demo field a host's demo household has
   * (only a host makes one, so there is none to sign in to here). Run shell.withoutServiceWorker first, then go to a page.
   */
  'shell.demo': async ({ page }) => {
    await page.context().route('**/api/auth/me', async (route) => {
      const res = await route.fetch();
      const me = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...me, demo: { expires_at: Date.now() + 86_400_000, link: { label: 'Make your own', href: '/menu' } } } });
    });
  },

  /** The demo bar sits wholly above the top bar (it covers no control), and its link is a full hit area. */
  'shell.demoBar': async ({ page }) => {
    const bar = page.getByRole('complementary', { name: 'Demo' });
    const [box, link, top] = await Promise.all([bar.boundingBox(), bar.getByRole('link').boundingBox(), page.getByRole('banner').boundingBox()]);
    expect(link!.height, 'the link is at least 44 px tall').toBeGreaterThanOrEqual(44);
    expect(box!.y + box!.height, 'the bar ends where the top bar starts').toBeLessThanOrEqual(top!.y + 1);
  },

  /**
   * Phone (WebKit): a flow that holds or fails a request with a network op needs the page out of the service worker's control,
   * since WebKit does not hand a controlled page's requests to the test's routes. Unregisters the worker, answers its script 404
   * for the rest of the test (so it does not come back), and reloads the page, which is then uncontrolled. Chromium routes
   * controlled requests as usual, so it is left alone.
   */
  'shell.withoutServiceWorker': async ({ page, ctx }) => {
    if (ctx.device !== 'phone') return;
    // first, so no registration can succeed; then the app (a flow's page may still be about:blank after a cached sign-in)
    await page.context().route(/\/sw\.js(\?.*)?$/, (r) => r.fulfill({ status: 404, body: '' }));
    await page.goto('/');
    await page.locator('#main').waitFor({ state: 'visible' });
    await page.evaluate(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    });
    await page.reload();
    await page.locator('#main').waitFor({ state: 'visible' });
    expect(await page.evaluate(() => navigator.serviceWorker.controller), 'the page is no longer controlled').toBeNull();
  },

  /** Phone: the tab bar is fixed and floats its --tabbar-off above the bottom edge of the screen. */
  'shell.tabbarFloating': async ({ page }) => {
    const box = (await page.locator('[data-tabbar]').boundingBox())!;
    const vh = await page.evaluate(() => window.innerHeight);
    const off = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[data-tabbar]')!).bottom));
    expect(off).toBeGreaterThan(0);
    expect(Math.round(box.y + box.height + off)).toBeCloseTo(vh, -1);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-tabbar]')!).position)).toBe('fixed');
  },
};
