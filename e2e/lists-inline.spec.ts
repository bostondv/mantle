import type { Locator, Page } from '@playwright/test';
import { api, expect, signIn, test } from './fixtures.ts';

// Typing a list in a run: Enter in an item's title saves it and opens a blank row under it; pasting several lines makes one item
// each. And the title does not move when it turns editable, and the caret lands where it was tapped.

interface Made {
  id: string;
}
const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function fresh(page: Page, name: string, titles: string[], kind: 'shopping' | 'todo' = 'shopping') {
  const list = await api<Made>(page, 'POST', '/api/lists', { title: name, kind });
  for (const title of [...titles].reverse()) await api(page, 'POST', `/api/lists/${list.id}/items`, { title });
  await page.goto(`/lists/${list.id}`);
  return list.id;
}
const titles = async (page: Page, id: string) =>
  (await api<{ items: Array<{ title: string; completed: boolean }> }>(page, 'GET', `/api/lists/${id}`)).items.filter((i) => !i.completed).map((i) => i.title);
const titleOf = (page: Page, text: string) => page.getByRole('button', { name: text, exact: true });

/**
 * Moves the caret to the start or end of the title with arrow keys. WebKit does not move the caret of a contenteditable for End
 * or Home (they scroll the page), so the arrows are used; titles here are short, and presses past the edge do nothing.
 */
const toEdge = async (page: Page, edge: 'start' | 'end') => {
  for (let i = 0; i < 4; i++) await page.keyboard.press(edge === 'end' ? 'ArrowRight' : 'ArrowLeft');
};

/** Dispatches a paste of `text` on the element (a synthetic ClipboardEvent: the clipboard itself is not reachable). */
const paste = (target: Locator, text: string) =>
  target.evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

test('Enter saves the row and opens a blank one; three Enters give three items in order', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const name = `Run ${tag()}`;
  const id = await fresh(page, name, ['A', 'Z']);
  try {
    await titleOf(page, 'A').click();
    await page.keyboard.press('Enter');
    const blank = page.getByRole('textbox', { name: 'New item' });
    await expect(blank).toBeFocused();
    await page.keyboard.type('milk');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'New item' })).toBeFocused();
    await page.keyboard.type('eggs');
    await page.keyboard.press('Enter');
    await page.keyboard.type('bread');
    await page.keyboard.press('Enter');
    await expect(titleOf(page, 'bread')).toBeVisible();
    await expect(blank).toBeFocused(); // the next blank row, or the Enter below goes nowhere
    await page.keyboard.press('Enter'); // on the empty row: ends
    await expect(page.locator('li[data-draft]')).toHaveCount(0);
    await expect.poll(() => titles(page, id)).toEqual(['A', 'milk', 'eggs', 'bread', 'Z']);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('Enter on an emptied title ends editing with no extra row', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const id = await fresh(page, `Empty ${tag()}`, ['Task one'], 'todo');
  try {
    await titleOf(page, 'Task one').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect(page.locator('li[data-draft]')).toHaveCount(0);
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await expect(titleOf(page, 'Task one')).toBeVisible();
    expect(await titles(page, id)).toEqual(['Task one']);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('a ticked item does not edit inline and has no delete button', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const id = await fresh(page, `Ticked ${tag()}`, ['A', 'B']);
  try {
    const { items } = await api<{ items: Array<{ id: string; title: string }> }>(page, 'GET', `/api/lists/${id}`);
    await api(page, 'PATCH', `/api/lists/${id}/items/${items.find((i) => i.title === 'A')!.id}`, { completed: true });
    await page.reload();
    // ticked rows fold behind their heading ("In the cart · N" on a shopping list, "Done · N" on a to-do list): open it
    await page.getByRole('button', { name: /^(In the cart|Done) · 1$/ }).click();
    // aria-disabled makes Playwright's actionability wait forever, so the click is forced (it still lands on the title)
    await titleOf(page, 'A').click({ force: true });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Item name' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete A' })).toHaveCount(0);
    await expect(titleOf(page, 'A')).toHaveAttribute('aria-disabled', 'true');
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('Down at the end of a title edits the row below, Up at the start the row above', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const id = await fresh(page, `Arrows ${tag()}`, ['A', 'B', 'C']);
  try {
    const edit = page.getByRole('textbox', { name: 'Item name' });
    await titleOf(page, 'A').click();
    await toEdge(page, 'end');
    await page.keyboard.press('ArrowDown');
    await expect(edit).toHaveText('B');
    await toEdge(page, 'end');
    await page.keyboard.press('ArrowDown');
    await expect(edit).toHaveText('C');
    await toEdge(page, 'end');
    await page.keyboard.press('ArrowDown'); // the last row: nothing below, editing stays
    await expect(edit).toHaveText('C');
    await toEdge(page, 'start');
    await page.keyboard.press('ArrowUp');
    await expect(edit).toHaveText('B');
    await toEdge(page, 'start');
    await page.keyboard.press('ArrowUp');
    await expect(edit).toHaveText('A');
    await page.keyboard.press('Enter');
    await expect.poll(() => titles(page, id)).toEqual(['A', 'B', 'C']);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('Tab indents the title being typed under the row above, Shift+Tab outdents it, and editing goes on', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const id = await fresh(page, `Indent ${tag()}`, ['A', 'B']);
  try {
    const rows = async () => (await api<{ items: Array<{ id: string; title: string; parent_id: string | null }> }>(page, 'GET', `/api/lists/${id}`)).items;
    const edit = page.getByRole('textbox', { name: 'Item name' });
    const aId = (await rows()).find((i) => i.title === 'A')!.id;
    await titleOf(page, 'B').click();
    await toEdge(page, 'end');
    await page.keyboard.type(' x');
    await page.keyboard.press('Tab'); // B becomes a subtask of A, its title as typed is saved, and the field keeps the caret
    await expect(edit).toBeFocused();
    await expect(edit).toHaveText('B x');
    await expect.poll(async () => (await rows()).find((i) => i.title === 'B x')?.parent_id).toBe(aId);
    await page.keyboard.type(' y');
    await expect(edit).toHaveText('B x y');
    await page.keyboard.press('Shift+Tab'); // and back to the top level
    await expect(edit).toBeFocused();
    // a top-level item may come back without parent_id (optional in the shared type): null and absent both mean top level
    await expect.poll(async () => (await rows()).find((i) => i.title === 'B x y')?.parent_id ?? null).toBeNull();
    await page.keyboard.press('Enter');
    await expect.poll(() => titles(page, id)).toEqual(['A', 'B x y']);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('pasting lines into the add field creates one item each, in order', { tag: ['@feat:lists.add-item'] }, async ({ page }) => {
  await signIn(page);
  const name = `Paste ${tag()}`;
  const id = await fresh(page, name, ['Z']);
  try {
    const field = page.getByLabel(`Add an item to ${name}`, { exact: true });
    await paste(field, 'milk\neggs\n\nbread');
    await expect(field).toHaveValue('');
    await expect.poll(() => titles(page, id)).toEqual(['milk', 'eggs', 'bread', 'Z']);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('pasting two lines into an item makes it the first and adds the second right after', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const id = await fresh(page, `Paste in ${tag()}`, ['A', 'B']);
  try {
    await titleOf(page, 'A').click();
    await paste(page.getByRole('textbox', { name: 'Item name' }), 'one\ntwo');
    await expect.poll(() => titles(page, id)).toEqual(['one', 'two', 'B']);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});

test('turning a long title editable moves nothing, and the caret lands where it was clicked', { tag: ['@feat:lists.item-edit'] }, async ({ page }) => {
  await signIn(page);
  const long = 'Organic free range eggs from the farmers market and also a very long note about brands sizes and what to avoid buying today';
  const id = await fresh(page, `Caret ${tag()}`, [long, 'Other']);
  try {
    const title = titleOf(page, long);
    const measure = () =>
      title.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = new Set(Array.from(range.getClientRects()).map((q) => Math.round(q.top)));
        return { top: r.top, left: r.left, width: r.width, height: r.height, lines: lines.size };
      });
    const before = await measure();
    expect(before.lines).toBeGreaterThan(1);
    // a point a quarter into the character at offset 70 (on a later line)
    const at = await title.evaluate((el, n) => {
      const text = el.firstChild as Text;
      const range = document.createRange();
      range.setStart(text, n);
      range.setEnd(text, n + 1);
      const q = range.getBoundingClientRect();
      return { x: q.left + q.width * 0.25, y: q.top + q.height / 2 };
    }, 70);
    await page.mouse.click(at.x, at.y);
    const edit = page.getByRole('textbox', { name: 'Item name' });
    await expect(edit).toBeFocused();
    const after = await edit.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = new Set(Array.from(range.getClientRects()).map((q) => Math.round(q.top)));
      const sel = getSelection()!;
      return { top: r.top, left: r.left, width: r.width, height: r.height, lines: lines.size, offset: sel.anchorOffset, inside: el.contains(sel.anchorNode), collapsed: sel.isCollapsed };
    });
    expect(after.top).toBeCloseTo(before.top, 0);
    expect(after.left).toBeCloseTo(before.left, 0);
    expect(after.width).toBeCloseTo(before.width, 0);
    expect(after.height).toBeCloseTo(before.height, 0);
    expect(after.lines).toBe(before.lines);
    expect(after.inside && after.collapsed).toBe(true);
    expect(after.offset).toBe(70);
  } finally {
    await api(page, 'DELETE', `/api/lists/${id}`);
  }
});
