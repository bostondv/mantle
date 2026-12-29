import type { AdapterAction, RunContext } from 'featuremap';
import type { Page } from '@playwright/test';

/** App-specific actions and assertions for the `lists` area, used from feature data as { do: { name: 'lists.<name>', args, as } }. Names must start with "lists.". */

const call = async (page: Page, ctx: RunContext, method: string, path: string, data?: unknown) => {
  const o = new URL(ctx.baseURL).origin;
  const res = await page.context().request.fetch(`${o}${path}`, {
    method,
    headers: { origin: o, accept: 'application/json', 'content-type': 'application/json' },
    data: method === 'GET' ? undefined : (data ?? {}),
  });
  const text = await res.text();
  if (!res.ok()) throw new Error(`${method} ${path} answered ${res.status()} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : undefined;
};

const listIds = async (page: Page, ctx: RunContext): Promise<string[]> => ((await call(page, ctx, 'GET', '/api/lists')) as { lists: Array<{ id: string }> }).lists.map((l) => l.id);

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : x === undefined ? [] : [String(x)]);

export const actions: Record<string, AdapterAction> = {
  /** The list ids in their saved order (keep it with `as`, put it back with lists.putOrder). */
  'lists.order': ({ page, ctx }) => listIds(page, ctx),

  /** Puts a saved order (args.from = the variable name) back. */
  'lists.putOrder': async ({ page, ctx, args, vars }) => {
    const ids = vars[String(args.from)] as string[] | undefined;
    if (!ids) throw new Error(`no saved order in {${String(args.from)}}`);
    await call(page, ctx, 'PUT', '/api/lists/order', { ids });
  },

  /** Polls until the saved order's first list is args.id (the order persists on the server, not just on screen). */
  'lists.expectFirst': async ({ page, ctx, args }) => {
    const want = String(args.id);
    let got: string[] = [];
    for (let i = 0; i < 40; i++) {
      got = await listIds(page, ctx);
      if (got[0] === want) return;
      await page.waitForTimeout(250);
    }
    throw new Error(`the first list is ${got[0]}, wanted ${want}`);
  },

  /**
   * Deletes the items titled args.titles from list args.list (undo for flows that add to a shared seeded list). Ticked ones
   * are unticked first: a deleted ticked item stays in the "Buy again" history and would crowd out the seeded suggestions.
   */
  'lists.deleteItems': async ({ page, ctx, args }) => {
    const list = String(args.list);
    const titles = strings(args.titles);
    const { items } = (await call(page, ctx, 'GET', `/api/lists/${encodeURIComponent(list)}`)) as { items: Array<{ id: string; title: string; completed: boolean }> };
    for (const item of items.filter((i) => titles.includes(i.title))) {
      const path = `/api/lists/${encodeURIComponent(list)}/items/${encodeURIComponent(item.id)}`;
      if (item.completed) await call(page, ctx, 'PATCH', path, { completed: false });
      await call(page, ctx, 'DELETE', path);
    }
  },

  /** Archives the lists titled args.titles (undo for flows that make a list through the UI). */
  'lists.archiveTitled': async ({ page, ctx, args }) => {
    const titles = strings(args.titles);
    const { lists } = (await call(page, ctx, 'GET', '/api/lists')) as { lists: Array<{ id: string; title: string }> };
    for (const l of lists.filter((x) => titles.includes(x.title))) await call(page, ctx, 'DELETE', `/api/lists/${encodeURIComponent(l.id)}`);
  },

  /**
   * A mouse drag of the list row `item` onto the upper or lower half of the row `over`, sliding `dx` px sideways on the way
   * (the indent / outdent gesture: more than 28 px right or left of where the row was lifted). Rows are found by their checkbox; the press lands on the row's drag handle.
   */
  'lists.slideTo': async ({ page, args }) => {
    const row = (name: string) => page.locator('li[data-item]', { has: page.getByRole('checkbox', { name, exact: true }) });
    const grip = await row(String(args.item)).locator('[data-grip]').boundingBox(); // a drag starts on the handle
    const a = await row(String(args.item)).boundingBox();
    const b = await row(String(args.over)).boundingBox();
    if (!a || !b) throw new Error(`no row to drag ${String(args.item)} or to drop onto ${String(args.over)}`);
    if (!grip) throw new Error(`${String(args.item)} has no drag handle`);
    const x0 = grip.x + grip.width / 2;
    const y0 = a.y + a.height / 2;
    const y1 = b.y + b.height * (args.where === 'above' ? 0.25 : 0.75);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x0 + 3, y0 + 3, { steps: 2 });
    await page.mouse.move(x0 + 8, y0 + 12, { steps: 3 }); // past the mouse slop: the row lifts here, the slide is read from this point
    await page.mouse.move(x0 + 8 + Number(args.dx ?? 0), y1, { steps: 14 });
    // hold: leave the row lifted over its target, so lists.release is the drop (the quality journey times that)
    if (!args.hold) await page.mouse.up();
  },

  /** Lets go of a row that lists.slideTo (hold: true) left lifted. */
  'lists.release': async ({ page }) => {
    await page.mouse.up();
  },
};
