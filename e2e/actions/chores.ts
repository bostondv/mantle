import type { Page } from '@playwright/test';
import type { AdapterAction } from 'featuremap';

/** A kid's column on the Chores board: "2 of 5 done" and the star balance (the last line of the header). */
async function kidColumn(page: Page, kid: string) {
  const header = page.locator('b').filter({ hasText: new RegExp(`^${kid}$`) }).first().locator('xpath=../..');
  const progress = await header.locator('small').first().innerText();
  const lines = (await header.innerText()).split('\n').map((s) => s.trim()).filter(Boolean);
  return { done: Number(progress.match(/^(\d+) of \d+ done/)?.[1]), balance: Number(lines[lines.length - 1]) };
}

/** A kid's card on the Rewards page: the innermost section with their name and "stars to spend". */
const kidCard = (page: Page, kid: string) =>
  page
    .locator('section')
    .filter({ hasText: 'stars to spend' })
    .filter({ has: page.getByText(kid, { exact: true }) })
    .filter({ hasNot: page.locator('section') });

/** The kid's balance on the Rewards page ("N stars to spend"). */
async function rewardsBalance(page: Page, kid: string) {
  return Number(await kidCard(page, kid).locator('small', { hasText: 'stars to spend' }).locator('xpath=preceding-sibling::b').innerText());
}

/** Polls `read` until every wanted key matches (when any is wanted), then returns what it read. */
async function until<T extends Record<string, number>>(read: () => Promise<T>, want: Partial<T>, label: string): Promise<T> {
  const end = Date.now() + 10_000;
  const ok = (v: T) => Object.entries(want).every(([k, w]) => w === undefined || v[k] === Number(w));
  let v = await read().catch(() => ({}) as T);
  while (!ok(v)) {
    if (Date.now() > end) throw new Error(`${label}: got ${JSON.stringify(v)}, wanted ${JSON.stringify(want)}`);
    await new Promise((r) => setTimeout(r, 150));
    v = await read().catch(() => ({}) as T);
  }
  return v;
}

/** `chores.kidColumn` { kid, done?, balance? }: { done, balance } of the kid's column on the board; with done/balance it polls until they match. */
const kidColumnAction: AdapterAction = ({ page, args }) =>
  until(() => kidColumn(page, String(args.kid)), { done: args.done === undefined ? undefined : Number(args.done), balance: args.balance === undefined ? undefined : Number(args.balance) }, `chores.kidColumn ${args.kid}`);

/** `chores.rewardsBalance` { kid, equals? }: the kid's "stars to spend" on /rewards; with `equals` it polls until it matches. */
const rewardsBalanceAction: AdapterAction = async ({ page, args }) => {
  const r = await until(async () => ({ n: await rewardsBalance(page, String(args.kid)) }), { n: args.equals === undefined ? undefined : Number(args.equals) }, `chores.rewardsBalance ${args.kid}`);
  return r.n;
};

/** `chores.tabsFit` { width }: the phone person strip fits one line at that viewport width: no sideways scroll, 5 buttons, each inside the screen and >= 40 px tall. */
const tabsFitAction: AdapterAction = async ({ page, args }) => {
  const width = Number(args.width);
  await page.setViewportSize({ width, height: 844 });
  const strip = page.getByRole('group', { name: 'People' });
  await strip.getByRole('button', { name: 'Household', exact: true }).waitFor({ state: 'visible' });
  const m = await strip.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth, buttons: Array.from(el.querySelectorAll('button')).map((b) => ({ right: b.getBoundingClientRect().right, h: b.getBoundingClientRect().height })) }));
  if (m.scroll > m.client) throw new Error(`strip scrollWidth ${m.scroll} > ${m.client} at ${width}`);
  if (m.buttons.length !== 5) throw new Error(`expected 5 person buttons, found ${m.buttons.length}`);
  for (const b of m.buttons) {
    if (b.right > width) throw new Error(`a person button ends at ${b.right}, beyond ${width}`);
    if (b.h < 40) throw new Error(`a person button is ${b.h}px tall, wanted >= 40`);
  }
};

const apiCall = (page: Page, baseURL: string, method: string, path: string) => {
  const origin = new URL(baseURL).origin;
  return page.context().request.fetch(`${origin}${path}`, { method, headers: { origin, accept: 'application/json', 'content-type': 'application/json' }, data: method === 'GET' ? undefined : {} });
};

/** `chores.deleteTitled` { title }: deletes (every copy of) today's chores with this exact title. Cleanup for chores a flow made through the UI. */
const deleteTitledAction: AdapterAction = async ({ page, args, ctx }) => {
  const board = (await (await apiCall(page, ctx.baseURL, 'GET', '/api/chores?date=2026-10-12')).json()) as { occurrences: Array<{ chore_id: string; title: string }> };
  for (const id of new Set(board.occurrences.filter((o) => o.title === args.title).map((o) => o.chore_id))) await apiCall(page, ctx.baseURL, 'DELETE', `/api/chores/${id}?scope=all`);
};

/** `chores.deleteRewardNamed` { name }: archives the rewards with this exact name. Cleanup for a reward a flow added through the UI. */
const deleteRewardAction: AdapterAction = async ({ page, args, ctx }) => {
  const r = (await (await apiCall(page, ctx.baseURL, 'GET', '/api/rewards')).json()) as { rewards: Array<{ id: string; name: string }> };
  for (const x of r.rewards.filter((w) => w.name === args.name)) await apiCall(page, ctx.baseURL, 'DELETE', `/api/rewards/${x.id}`);
};

/** App-specific actions and assertions for the `chores` area, used from feature data as { do: { name: 'chores.<name>', args, as } }. Names must start with "chores.". */
export const actions: Record<string, AdapterAction> = { 'chores.kidColumn': kidColumnAction, 'chores.rewardsBalance': rewardsBalanceAction, 'chores.tabsFit': tabsFitAction, 'chores.deleteTitled': deleteTitledAction, 'chores.deleteRewardNamed': deleteRewardAction };
