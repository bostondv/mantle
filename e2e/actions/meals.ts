import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `meals` area, used from feature data as { do: { name: 'meals.<name>', args, as } }. Names must start with "meals.". */

const origin = (baseURL: string) => new URL(baseURL).origin;
const num = (x: unknown) => Number(x);

/** Deletes the Groceries items whose title matches `match` (a regex source, case-insensitive): cleanup after "Shop for the week". */
const removeGroceries: AdapterAction = async ({ page, args, ctx }) => {
  const o = origin(ctx.baseURL);
  const headers = { origin: o, accept: 'application/json', 'content-type': 'application/json' };
  const res = await page.context().request.fetch(`${o}/api/lists/groceries`, { headers });
  if (!res.ok()) return;
  const list = (await res.json()) as { items: Array<{ id: string; title: string }> };
  const re = new RegExp(String(args.match), 'i');
  for (const item of list.items.filter((i) => re.test(i.title))) {
    await page.context().request.fetch(`${o}/api/lists/groceries/items/${encodeURIComponent(item.id)}`, { method: 'DELETE', headers, data: {} });
  }
};

/**
 * The add-meal popover sits next to the tapped item: beside it (left edge at or past the item's right edge, top within 80 px) or
 * under it (top at or past the item's bottom, still overlapping it horizontally). Both rects come from `measure` ops.
 */
const nextTo: AdapterAction = ({ args }) => {
  const item = args.item as Record<string, unknown>;
  const pop = args.pop as Record<string, unknown>;
  const beside = num(pop.left) >= num(item.right) - 1 && Math.abs(num(pop.top) - num(item.top)) <= 80;
  const below = num(pop.top) >= num(item.bottom) - 1 && num(pop.right) > num(item.left);
  if (!(beside || below)) throw new Error(`popover ${JSON.stringify(pop)} is not next to the item ${JSON.stringify(item)}`);
};

/**
 * While a dish is lifted by touch its pill rides above the finger (about 48 px), so the slot under the finger stays visible: the
 * pill's bottom edge is at least `gap` px above the middle of the slot `[data-mslot=slot]`, where the finger is.
 */
const ghostAboveFinger: AdapterAction = async ({ page, args }) => {
  const gap = args.gap === undefined ? 40 : num(args.gap);
  const slot = (await page.locator(`[data-mslot="${String(args.slot)}"]`).first().boundingBox())!;
  const ghost = (await page.locator('body > div[class*="ghost"]').first().boundingBox())!;
  const fingerY = slot.y + slot.height / 2;
  if (ghost.y + ghost.height > fingerY - gap) throw new Error(`the lifted pill (bottom ${ghost.y + ghost.height}) is not ${gap}px above the finger (${fingerY})`);
};

/** An <img> with this alt text is visible and really decoded (the QR code from /api/qr). */
const imageLoaded: AdapterAction = async ({ page, args }) => {
  const img = page.getByRole('img', { name: String(args.alt) });
  await img.waitFor({ state: 'visible' });
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    if ((await img.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0)) === true) return;
    await page.waitForTimeout(150);
  }
  throw new Error(`image "${String(args.alt)}" never loaded`);
};

export const actions: Record<string, AdapterAction> = {
  'meals.removeGroceries': removeGroceries,
  'meals.nextTo': nextTo,
  'meals.ghostAboveFinger': ghostAboveFinger,
  'meals.imageLoaded': imageLoaded,
};
