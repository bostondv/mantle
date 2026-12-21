import { PROFILES, api, expect, signIn, test } from './fixtures.ts';

// Device photos on the recipe screens. A photo the server refuses is put back to the one it kept, so the rest of a draft
// still saves. Save waits while a photo is uploading.
// The prod build registers a service worker, and its fetches bypass page.route, so these routes would miss them. Blocking
// service workers keeps the routes in charge (the dev server registers none, which is why these passed there).
test.use({ serviceWorkers: 'block' });

const EMPTY = { servings: null, prep_minutes: null, cook_minutes: null, tags: [], ingredients: [], steps: [] };

test('a refused draft photo is put back and the draft keeps saving', { tag: ['@feat:recipes.draft'] }, async ({ page }) => {
  await signIn(page);
  const title = `Refused photo ${Date.now()}`;
  const draft = await api<{ id: string }>(page, 'POST', '/api/drafts', { draft: { ...EMPTY, title } });
  // The first draft save after the device photo uploads carries its key, so refuse that one.
  let uploaded = false;
  let refused = false;
  await page.route('**/api/recipes/photo', async (route) => {
    uploaded = true;
    await route.continue();
  });
  await page.route(`**/api/drafts/${draft.id}`, async (route) => {
    if (route.request().method() === 'PATCH' && uploaded && !refused) {
      refused = true;
      await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'photo_not_found' }) });
      return;
    }
    await route.continue();
  });
  await page.goto(`/drafts/${draft.id}`);
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(title);
  await page.locator('input[type="file"]').setInputFiles(PROFILES.phone.photo);
  await expect(page.getByText('That photo was lost. Choose it again.')).toBeVisible();
  await expect(page.getByText('No photo', { exact: true })).toBeVisible();

  const edited = `${title} edited`;
  await page.getByLabel('Title', { exact: true }).fill(edited);
  await expect
    .poll(async () => (await api<{ draft: { title: string } | null }>(page, 'GET', `/api/drafts/${draft.id}`)).draft?.title)
    .toBe(edited);
});

test('Save waits while a device photo uploads', { tag: ['@feat:recipes.new'] }, async ({ page }) => {
  await signIn(page);
  let release: () => void = () => {};
  const uploaded = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  await page.route('**/api/recipes/photo', async (route) => {
    await uploaded;
    await route.continue();
  });
  const title = `Waiting photo ${Date.now()}`;
  await page.goto('/recipes/new');
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.locator('input[type="file"]').setInputFiles(PROFILES.phone.photo);
  const save = page.getByRole('button', { name: 'Save recipe', exact: true });
  await expect(page.getByText('Uploading…')).toBeVisible();
  await expect(save).toBeDisabled();
  release();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('Recipe saved')).toBeVisible();
  const found = await api<{ recipes: { title: string; photo_url: string | null }[] }>(page, 'GET', `/api/recipes?q=${encodeURIComponent(title)}`);
  expect(found.recipes.find((r) => r.title === title)?.photo_url).toBeTruthy();
});
