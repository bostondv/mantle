import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `photos` area, used from feature data as { do: { name: 'photos.<name>', args, as } }. Names must start with "photos.". */
export const actions: Record<string, AdapterAction> = {
  /**
   * A horizontal swipe on the photo viewer, as touch events (the viewer turns the page on a swipe of more than 50 px). Phone only in
   * practice: the phone hides the Previous and Next buttons. Touch events are dispatched directly, since the mouse makes none.
   */
  'photos.swipe': async ({ page, args }) => {
    const viewer = page.getByRole('dialog', { name: /photo \d of \d/ });
    await viewer.evaluate((el, dir) => {
      const r = el.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const [from, to] = dir === 'prev' ? [r.left + 40, r.right - 40] : [r.right - 40, r.left + 40];
      const fire = (type: string, x: number, touches: unknown[]) => {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'touches', { value: touches });
        Object.defineProperty(ev, 'changedTouches', { value: [{ identifier: 1, clientX: x, clientY: y }] });
        el.dispatchEvent(ev);
      };
      fire('touchstart', from, [{ identifier: 1, clientX: from, clientY: y }]);
      fire('touchend', to, []);
    }, args.dir === 'prev' ? 'prev' : 'next');
  },
  /** Deletes every album with this exact name (an undo for albums a flow made through the screen, whose id it never learns). */
  'photos.removeAlbums': async ({ page, args, ctx }) => {
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    const list = await page.context().request.fetch(`${origin}/api/photos/albums`, { headers });
    const { albums } = (await list.json()) as { albums: Array<{ id: string; name: string }> };
    for (const a of albums.filter((x) => x.name === String(args.name))) {
      await page.context().request.fetch(`${origin}/api/photos/albums/${encodeURIComponent(a.id)}`, { method: 'DELETE', headers, data: {} });
    }
  },
};
