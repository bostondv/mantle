import { expect, devices, test as base, type Locator, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { BASE } from './env.ts';
import { isBenignPageError } from './page-errors.ts';

/** The clock is pinned on the Worker (local): Monday 2026-10-12 15:20, America/Toronto. */
export const TODAY = '2026-10-12';

/**
 * Per-project data. Phone and tablet run against the same DB at the same time, so each project gets its own kid
 * (balances never mix), its own sign-in member (sessions never cross), its own meal weeks and its own photo.
 * Emails are the example household's (household.example.json), never a real address.
 */
export interface Profile {
  kid: string;
  kidId: string;
  email: string;
  photo: string;
  /** Mondays with no meals planned by the seed: journey 11 (plan, change, clear) and journey 12 (shop). */
  weeks: { plan: string; shop: string };
  /** Journey 16: a seeded recipe whose third step has a timed step. Cooking is logged once per recipe per day. */
  cook: { recipe: string; timer: string };
}

const photo = (name: string) => fileURLToPath(new URL(`../fixtures/photos/display/${name}`, import.meta.url));

export const PROFILES: Record<string, Profile> = {
  phone: {
    kid: 'Nora',
    kidId: 'nora',
    email: 'morgan@example.com',
    photo: photo('01f9bdb7c98163c6.webp'),
    weeks: { plan: '2026-10-19', shop: '2026-10-26' },
    cook: { recipe: 'rcp-fajitas', timer: '20 minutes' },
  },
  tablet: {
    kid: 'Felix',
    kidId: 'felix',
    email: 'jamie@example.com',
    photo: photo('2a794dd821f23df8.webp'),
    weeks: { plan: '2026-11-02', shop: '2026-11-09' },
    cook: { recipe: 'rcp-rigatoni', timer: '2 minutes' },
  },
};

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A JSON call to the Worker as the signed-in page (same cookies, same-origin Origin header for writes). */
export async function api<T = unknown>(page: Page, method: Method, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(`${BASE}${path}`, {
    method,
    headers: { origin: BASE, accept: 'application/json', 'content-type': 'application/json' },
    data: method === 'GET' ? undefined : (data ?? {}),
  });
  const text = await res.text();
  if (!res.ok()) throw new Error(`${method} ${path} failed: ${res.status()} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Dev sign-in (ENV=local only): the sign-in page's "Sign in as {name}" button. */
export async function signIn(page: Page, name = 'Morgan') {
  await page.goto('/signin');
  await page.getByRole('button', { name: `Sign in as ${name}`, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today' }).first()).toBeVisible();
}

const TAB_SECTIONS = ['Today', 'Calendar', 'Meals', 'Lists'];
export type Section = 'Today' | 'Calendar' | 'Chores' | 'Lists' | 'Meals' | 'Recipes' | 'Photos';

/** Opens a section from the tab bar (phone) or the rail (tablet). Phone sections outside the tab bar go through Menu. */
export async function goSection(page: Page, name: Section) {
  const wide = (page.viewportSize()?.width ?? 0) >= 700;
  if (wide || TAB_SECTIONS.includes(name)) {
    const linkName = wide && name === 'Today' ? 'Mantle home' : name;
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: linkName, exact: true }).click();
  } else {
    await page.getByRole('link', { name: 'Menu', exact: true }).click();
    await page.getByRole('link', { name, exact: true }).click();
  }
}

/** The Add menu (rail or tab bar centre button), open. Pick a tile by its title. */
export async function openAddMenu(page: Page) {
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add', exact: true })).toBeVisible();
}

/** True at phone width (the phone header pattern: no per-screen Add buttons, the tab bar's + instead). */
export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 700;

/**
 * The field that adds items to the open list. Wide: the list's own "Add an item to <list>" field. Phone: the + menu's
 * "List item" tile opens the Add item sheet (it stays open after each Enter, with the field cleared). Call `done()` to close the sheet
 * (a no-op on wide screens) before touching the list behind it.
 */
export async function listAdder(page: Page, list: string): Promise<{ field: Locator; done: () => Promise<void> }> {
  if (!isPhone(page)) return { field: page.getByLabel(`Add an item to ${list}`, { exact: true }), done: async () => {} };
  await openAddMenu(page);
  await page.getByRole('button', { name: /^List item/ }).click();
  const dialog = page.getByRole('dialog', { name: `Add to ${list}` });
  await expect(dialog).toBeVisible();
  return {
    field: dialog.getByRole('textbox', { name: 'Item' }),
    done: async () => {
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(dialog).toBeHidden();
    },
  };
}

/** Starts a create flow: the screen's own button on wide screens, the + menu tile on phones. */
export async function addFromScreen(page: Page, wideButton: Locator, tile: RegExp) {
  if (isPhone(page)) {
    await openAddMenu(page);
    await page.getByRole('button', { name: tile }).click();
  } else {
    await wideButton.click();
  }
}

/**
 * Frame pairing (plan section 1). `frame` is an unpaired browser at /pair; `approver` is signed in and types the
 * code. Ends with the frame on Today.
 */
export async function pairFrame(approver: Page, frame: Page, deviceName: string) {
  await frame.goto('/pair');
  const code = (await frame.locator('#pair-code').innerText()).replace(/\s+/g, '');
  expect(code).toMatch(/^\d{6}$/);
  await approver.goto('/pair/approve');
  await approver.getByLabel('Frame code').fill(code);
  await approver.getByLabel('Name this frame').fill(deviceName);
  const approve = approver.getByRole('button', { name: 'Approve for 1 year' });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(approver.getByRole('heading', { name: 'Frame approved' })).toBeVisible();
  // the frame polls every 3 s, then claims its session
  await expect(frame.getByRole('heading', { name: 'Today' }).first()).toBeVisible({ timeout: 20_000 });
}

/**
 * A recipe whose ingredients carry this test's tag. Seeded lines may already be on Groceries (earlier runs add them),
 * and a line that is already on the list starts unticked, so the shop journeys use these.
 */
export async function makeRecipe(page: Page, tag: string): Promise<{ id: string; item: string }> {
  const item = `mango${tag.replace(/[^a-z0-9]/gi, '')}`;
  const recipe = await api<{ id: string }>(page, 'POST', '/api/recipes', {
    title: `Test dish ${tag}`,
    servings: 4,
    ingredients: [{ raw: `2 cups ${item}` }, { raw: '1 tsp salt' }],
    steps: ['Mix everything.'],
  });
  return { id: recipe.id, item };
}

/** Today's chores (the board for TODAY): occurrences that belong to a chore with this title. */
export async function choreIdsTitled(page: Page, title: string): Promise<string[]> {
  const board = await api<{ occurrences: Array<{ chore_id: string; title: string }> }>(page, 'GET', `/api/chores?date=${TODAY}`);
  return [...new Set(board.occurrences.filter((o) => o.title === title).map((o) => o.chore_id))];
}

/** Signs out a device the test paired (the Devices API; a no-op when it is already gone). */
export async function removeDeviceNamed(page: Page, name: string) {
  const { devices } = await api<{ devices: Array<{ id: string; device_name: string }> }>(page, 'GET', '/api/devices');
  for (const d of devices.filter((x) => x.device_name === name)) await api(page, 'DELETE', `/api/devices/${d.id}`);
}

/** Calendar events in the week of TODAY with this title. */
export async function eventIdsTitled(page: Page, title: string): Promise<string[]> {
  const r = await api<{ events: Array<{ id: string; title: string }> }>(page, 'GET', '/api/calendar/events?from=2026-10-12&to=2026-10-18');
  return r.events.filter((e) => e.title === title).map((e) => e.id);
}

export const test = base.extend<{
  profile: Profile;
  tag: string;
  cleanup: (fn: () => Promise<unknown>) => void;
  peer: Page;
  pageErrors: string[];
  engine: string;
}>({
  profile: async ({}, use, testInfo) => {
    await use(PROFILES[testInfo.project.name]!);
  },

  // Unique suffix for titles created by this test, so reruns and the other project never collide.
  tag: async ({}, use, testInfo) => {
    await use(`${testInfo.project.name}-${Math.random().toString(36).slice(2, 6)}`);
  },

  // Undo what the test created, in reverse order, even when it failed. Runs before `page` closes.
  cleanup: async ({ page }, use) => {
    const undo: Array<() => Promise<unknown>> = [];
    await use((fn) => {
      undo.push(fn);
    });
    for (const fn of undo.reverse()) await fn().catch(() => undefined);
  },

  // A second browser (second context) at the same size as this project: the frame in pairing.
  peer: async ({ browser }, use, testInfo) => {
    const device = testInfo.project.name === 'phone' ? devices['iPhone 13'] : { viewport: testInfo.project.use.viewport ?? { width: 1280, height: 800 }, hasTouch: true };
    const { defaultBrowserType: _ignored, ...options } = device as typeof devices['iPhone 13'] & { defaultBrowserType?: string };
    const context = await browser.newContext(options);
    const page = await context.newPage();
    await use(page);
    await context.close();
  },

  // The Chrome 113 projects must really run Chrome 113 (the config says so when the binary is missing and falls back to the bundled one).
  engine: [
    async ({ browser }, use, testInfo) => {
      if (testInfo.project.use.launchOptions?.executablePath) expect(browser.version(), 'wide projects run the frame engine').toMatch(/^113\./);
      await use(browser.version());
    },
    { auto: true },
  ],

  // Uncaught page errors fail the test, in every journey (browser notices listed in page-errors.ts do not).
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => {
        if (!isBenignPageError(e.message)) errors.push(e.message);
      });
      await use(errors);
      expect(errors, 'uncaught page errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
