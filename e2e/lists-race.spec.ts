import { api, expect, listAdder, signIn, test } from './fixtures.ts';

// Two adds to one list while a read of that list is still out. The read goes out once the first add is saved, so its answer
// predates the second add and is dropped; the read that replaces it must bring both items back with their real ids, so both can
// be ticked. Without that, the first item keeps its tmp- id and its checkbox stays disabled. page.route holds that read, so the
// order is fixed rather than timed.
// The prod build registers a service worker, and its fetches bypass page.route, so the held read would be answered by the worker
// and never reach the route. Blocking service workers keeps the route in charge (as in recipes-photo.spec.ts).
test.use({ serviceWorkers: 'block' });

const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

test('two adds while a read of the list is out: both get real ids and can be ticked', { tag: ['@feat:lists'] }, async ({ page }) => {
  await signIn(page);
  const title = `Race ${tag()}`;
  const { id } = await api<{ id: string }>(page, 'POST', '/api/lists', { title, kind: 'shopping' });
  const listPath = `/api/lists/${id}`;
  const itemsPath = `${listPath}/items`;
  // reads of the list are held from the first add on: the page's own first read has finished by then, so only the read that
  // the save triggers is held (and the reads after it go through)
  let armed = false;
  let heldCount = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route((url) => url.pathname === itemsPath, (route) => {
    if (route.request().method() === 'POST') armed = true;
    return route.continue();
  });
  await page.route((url) => url.pathname === listPath, async (route) => {
    if (!armed || route.request().method() !== 'GET') return route.continue();
    armed = false;
    heldCount++;
    await released;
    return route.continue();
  });
  try {
    await page.goto(`/lists/${id}`);
    const { field, done } = await listAdder(page, title);
    await field.fill('Crackers');
    await field.press('Enter');
    await expect.poll(() => heldCount).toBe(1); // the read the first save triggered is out, and held

    const secondSaved = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === itemsPath);
    await field.fill('Oat milk');
    await field.press('Enter');
    await secondSaved;
    release(); // the held read is answered now: it was sent before the second add, so the screen must not keep its answer
    await done();

    const crackers = page.getByRole('checkbox', { name: 'Crackers', exact: true });
    await expect(crackers).toBeEnabled();
    await expect(page.getByRole('checkbox', { name: 'Oat milk', exact: true })).toBeEnabled();
    await crackers.click();
    await expect
      .poll(async () => (await api<{ items: Array<{ title: string; completed: boolean }> }>(page, 'GET', listPath)).items.find((i) => i.title === 'Crackers')?.completed)
      .toBe(true);
  } finally {
    release();
    await api(page, 'DELETE', listPath);
  }
});
