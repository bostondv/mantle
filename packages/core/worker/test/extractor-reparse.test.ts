import { describe, expect, it } from 'vitest';
import { WorkersAiExtractor, reparseIngredient } from '../src/providers/recipe-extractor.ts';

describe('extracted ingredients are re-parsed by our parser', () => {
  it('takes qty/unit/item from raw when the model left them empty or flagged the line unparsed', () => {
    expect(reparseIngredient({ raw: '40 cloves of garlic', qty: null, unit: null, item: null, note: null, grp: null, flag: 'unparsed' }))
      .toMatchObject({ qty: 40, unit: 'clove', item: 'garlic' });
    expect(reparseIngredient({ raw: '2 tablespoons cherry peppers', qty: null, unit: null, item: 'cherry peppers', note: null, grp: null }))
      .toMatchObject({ qty: 2, unit: 'tbsp', item: 'cherry peppers' });
  });

  it("keeps the model's guessed flag and group", () => {
    expect(reparseIngredient({ raw: '1 lb sausage', qty: 1, unit: 'lb', item: 'sausage', note: null, grp: 'Sandwich', flag: 'guessed' }))
      .toMatchObject({ qty: 1, unit: 'lb', item: 'sausage', grp: 'Sandwich', flag: 'guessed' });
  });

  it('marks lines with no amount as missing', () => {
    expect(reparseIngredient({ raw: 'olive oil', qty: null, unit: null, item: null, note: null, grp: null })).toMatchObject({ item: 'olive oil', flag: 'missing' });
  });
});

describe('WorkersAiExtractor.fromCaption (compact reply)', () => {
  const run = (reply: unknown, calls: { n: number } = { n: 0 }) =>
    new WorkersAiExtractor({ run: async () => { calls.n++; return { response: reply }; } }).fromCaption('text', 'https://x.test/p');

  it('flattens grouped ingredient lines to raw + group and fills the parse in code', async () => {
    const d = await run({
      title: 'Sandwich', tags: ['x'], steps: ['Cook.'],
      ingredients: [{ group: null, items: ['1 egg'] }, { group: 'Sauce', items: ['1/2 cup honey', 'Salt'] }],
    });
    expect(d.ingredients).toMatchObject([
      { raw: '1 egg', qty: 1, item: 'egg', grp: null },
      { raw: '1/2 cup honey', qty: 0.5, unit: 'cup', item: 'honey', grp: 'Sauce' },
      { raw: 'Salt', qty: null, flag: 'missing', grp: 'Sauce' },
    ]);
  });

  it('still accepts plain strings and ingredient objects', async () => {
    const d = await run({ title: 'T', steps: [], ingredients: ['2 tbsp oil', { raw: '3 cloves garlic', grp: 'A' }] });
    expect(d.ingredients).toMatchObject([{ raw: '2 tbsp oil', qty: 2, unit: 'tbsp' }, { raw: '3 cloves garlic', grp: 'A', unit: 'clove' }]);
  });

  it('makes at most 2 model calls and reports the first schema issue', async () => {
    const calls = { n: 0 };
    await expect(run({ steps: [] }, calls)).rejects.toMatchObject({ issues: [{ path: ['title'] }] });
    expect(calls.n).toBe(2);
  });
});
