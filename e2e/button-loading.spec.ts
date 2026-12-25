import { expect, signIn, test } from './fixtures.ts';

// A button waiting on the server shows a spinner in place: same size, same name, not dimmed, and a second tap does nothing.
// Blocking service workers keeps page.route in charge of the request (the prod build's worker would bypass it).
test.use({ serviceWorkers: 'block' });

test('a loading button keeps its size and sends one request', { tag: ['@feat:settings.data'] }, async ({ page }) => {
  await signIn(page);
  let requests = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  await page.route('**/api/household/export', async (route) => {
    requests++;
    await held;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto('/settings/data');
  const button = page.getByRole('button', { name: 'Export everything', exact: true });
  await button.scrollIntoViewIfNeeded();
  // layout size, not boundingBox: the pressed state scales the button for a moment
  const size = () => button.evaluate((el: HTMLElement) => ({ width: el.offsetWidth, height: el.offsetHeight }));
  const before = await size();

  await button.dblclick();
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect(button).toBeDisabled();
  await expect(button).toHaveCSS('opacity', '1');
  expect(await size()).toEqual(before);
  await button.click({ force: true });
  expect(requests).toBe(1);

  release();
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveAttribute('aria-busy');
  expect(await size()).toEqual(before);
  expect(requests).toBe(1);
});
