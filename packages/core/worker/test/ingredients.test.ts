import { describe, expect, it } from 'vitest';
import { combineGroceries, taskItemName } from '../src/meals/grocery.ts';
import type { ShopIngredient } from '../src/meals/grocery.ts';
import {
  canonicalItem, formatQty, normaliseUnit, parseIngredient, parseIngredientLines, parseNumber, qtyText, scaleFactor, scaleQty,
} from '../src/meals/ingredient.ts';
import { decodeEntities, extractRecipe, parseDuration } from '../src/meals/jsonld.ts';
import { validateWithRetry } from '../src/meals/draft.ts';
import { checkFetchUrl, FetchPageFetcher, FetchRefused, safeGet } from '../src/providers/fetch-page.ts';
import { WorkersAiExtractor } from '../src/providers/recipe-extractor.ts';

describe('parseNumber', () => {
  it.each([
    ['1', 1], ['2.5', 2.5], ['.5', 0.5], ['1/2', 0.5], ['3/4', 0.75], ['1 1/2', 1.5], ['1-1/2', 1.5], ['½', 0.5], ['1½', 1.5], ['1 ½', 1.5], ['2 ¼', 2.25], ['¾', 0.75],
  ])('%s -> %s', (s, n) => expect(parseNumber(s)).toBeCloseTo(n as number, 5));
  it('rejects non-numbers and 1/0', () => {
    expect(parseNumber('abc')).toBeNull();
    expect(parseNumber('1/0')).toBeNull();
  });
});

describe('normaliseUnit', () => {
  it.each([
    ['Tablespoons', 'tbsp'], ['tbsp.', 'tbsp'], ['teaspoon', 'tsp'], ['cups', 'cup'], ['Grams', 'g'], ['kilograms', 'kg'], ['millilitres', 'ml'],
    ['liters', 'l'], ['ounces', 'oz'], ['pounds', 'lb'], ['lbs', 'lb'], ['cloves', 'clove'], ['cans', 'can'], ['pinches', 'pinch'], ['fl oz', 'fl oz'],
  ])('%s -> %s', (w, u) => expect(normaliseUnit(w)).toBe(u));
  it('is null for non-units', () => {
    expect(normaliseUnit('onion')).toBeNull();
    expect(normaliseUnit(null)).toBeNull();
  });
});

describe('parseIngredient', () => {
  const p = (s: string) => {
    const { raw: _r, ...rest } = parseIngredient(s);
    return rest;
  };
  it('whole numbers with units', () => {
    expect(p('2 tbsp olive oil')).toMatchObject({ qty: 2, unit: 'tbsp', item: 'olive oil', note: null });
    expect(p('500 g flour')).toMatchObject({ qty: 500, unit: 'g', item: 'flour' });
    expect(p('500g flour')).toMatchObject({ qty: 500, unit: 'g', item: 'flour' });
  });
  it('fractions, unicode and mixed', () => {
    expect(p('1/2 cup chicken broth')).toMatchObject({ qty: 0.5, unit: 'cup', item: 'chicken broth' });
    expect(p('1½ lb chicken thighs, boneless, sliced')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'chicken thighs', note: 'boneless, sliced' });
    expect(p('1 1/2 lb ground turkey')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'ground turkey' });
    expect(p('1-1/2 cups milk')).toMatchObject({ qty: 1.5, unit: 'cup', item: 'milk' });
    expect(p('¼ cup vodka')).toMatchObject({ qty: 0.25, unit: 'cup', item: 'vodka' });
    expect(p('0.5 tsp salt')).toMatchObject({ qty: 0.5, unit: 'tsp', item: 'salt' });
  });
  it('meal-kit "unit(s)" and other "(s)" suffixes are not items or notes', () => {
    expect(p('1 unit(s) Sweet Potato')).toMatchObject({ qty: 1, unit: null, item: 'sweet potato', note: null });
    expect(p('2 units sweet potatoes')).toMatchObject({ qty: 2, unit: null, item: 'sweet potatoes', note: null });
    expect(p('½ Unit(s) Lemon, zested')).toMatchObject({ qty: 0.5, unit: null, item: 'lemon', note: 'zested' });
    expect(p('2 clove(s) garlic')).toMatchObject({ qty: 2, unit: 'clove', item: 'garlic', note: null });
    expect(p('2 tomato(es)')).toMatchObject({ qty: 2, item: 'tomato', note: null });
  });
  it('mixed numbers with a space before a unicode fraction', () => {
    expect(p('1 ½ pounds peeled shrimp')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'peeled shrimp', note: null });
    expect(p('2 ¼ cups flour')).toMatchObject({ qty: 2.25, unit: 'cup', item: 'flour' });
    expect(p('1 ½ lb chicken thighs, boneless')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'chicken thighs', note: 'boneless' });
    expect(p('1 ½ tsp salt')).toMatchObject({ qty: 1.5, unit: 'tsp', item: 'salt' });
    expect(p('2 ⅔ cups milk')).toMatchObject({ qty: 2 + 2 / 3, unit: 'cup', item: 'milk' });
  });
  it('mixed numbers written with ASCII fractions and no space', () => {
    expect(p('1 1/2 pounds shrimp')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'shrimp' });
    expect(p('1-1/2 pounds shrimp')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'shrimp' });
    expect(p('1½ pounds shrimp')).toMatchObject({ qty: 1.5, unit: 'lb', item: 'shrimp' });
    expect(p('2 1/4 ounces cheese')).toMatchObject({ qty: 2.25, unit: 'oz', item: 'cheese' });
    expect(p('2-1/4 ounces cheese')).toMatchObject({ qty: 2.25, unit: 'oz', item: 'cheese' });
    expect(p('2¼ ounces cheese')).toMatchObject({ qty: 2.25, unit: 'oz', item: 'cheese' });
    expect(p('2 ¼ ounces cheese')).toMatchObject({ qty: 2.25, unit: 'oz', item: 'cheese' });
  });
  it('pound, ounce and other unit words after every mixed-number form', () => {
    for (const [line, unit] of [
      ['1 ½ pounds beef', 'lb'], ['1 ½ pound beef', 'lb'], ['1 ½ lbs beef', 'lb'], ['1 ½ lb beef', 'lb'],
      ['1 ½ ounces beef', 'oz'], ['1 ½ ounce beef', 'oz'], ['1 ½ oz beef', 'oz'],
      ['1 ½ kilograms beef', 'kg'], ['1 ½ grams beef', 'g'], ['1 ½ tablespoons beef', 'tbsp'],
    ] as const) {
      expect(p(line), line).toMatchObject({ qty: 1.5, unit, item: 'beef' });
      expect(p(line.replace('1 ½', '1½')), line).toMatchObject({ qty: 1.5, unit, item: 'beef' });
      expect(p(line.replace('1 ½', '1 1/2')), line).toMatchObject({ qty: 1.5, unit, item: 'beef' });
      expect(p(line.replace('1 ½', '1-1/2')), line).toMatchObject({ qty: 1.5, unit, item: 'beef' });
    }
  });
  it('pound and ounce words on whole and fraction-only quantities', () => {
    expect(p('2 pounds potatoes')).toMatchObject({ qty: 2, unit: 'lb', item: 'potatoes' });
    expect(p('½ pound butter')).toMatchObject({ qty: 0.5, unit: 'lb', item: 'butter' });
    expect(p('12 ounces pasta')).toMatchObject({ qty: 12, unit: 'oz', item: 'pasta' });
    expect(p('1 pound. beef')).toMatchObject({ qty: 1, unit: 'lb', item: 'beef' });
  });
  it('ranges take the top and are flagged guessed', () => {
    expect(p('2–3 cloves garlic')).toMatchObject({ qty: 3, unit: 'clove', item: 'garlic', flag: 'guessed' });
    expect(p('2-3 tbsp honey')).toMatchObject({ qty: 3, unit: 'tbsp', flag: 'guessed' });
    expect(p('1 to 2 limes')).toMatchObject({ qty: 2, item: 'limes', flag: 'guessed' });
  });
  it('count items with no unit', () => {
    expect(p('3 bell peppers, mixed colours, sliced')).toMatchObject({ qty: 3, unit: null, item: 'bell peppers', note: 'mixed colours, sliced' });
    expect(p('2 large eggs')).toMatchObject({ qty: 2, unit: null, item: 'large eggs' });
  });
  it('parentheticals become notes, before or after the unit', () => {
    expect(p('1 can (28 oz) crushed tomatoes')).toMatchObject({ qty: 1, unit: 'can', item: 'crushed tomatoes', note: '28 oz' });
    expect(p('1 (14 oz) can black beans, drained')).toMatchObject({ qty: 1, unit: 'can', item: 'black beans', note: '14 oz; drained' });
    expect(p('2 cups spinach (packed)')).toMatchObject({ item: 'spinach', note: 'packed' });
  });
  it('"of" after a unit and garlic cloves', () => {
    expect(p('2 cups of flour')).toMatchObject({ qty: 2, unit: 'cup', item: 'flour' });
    expect(p('4 garlic cloves, minced')).toMatchObject({ qty: 4, unit: 'clove', item: 'garlic', note: 'minced' });
    expect(p('4 cloves garlic')).toMatchObject({ qty: 4, unit: 'clove', item: 'garlic' });
  });
  it('lines without an amount are parsed and flagged missing (unless "to taste")', () => {
    expect(p('Maple syrup, to serve')).toMatchObject({ qty: null, item: 'maple syrup', note: 'to serve', flag: 'missing' });
    expect(p('Salt and pepper, to taste')).toMatchObject({ qty: null, item: 'salt and pepper', note: 'to taste' });
    expect(p('Salt and pepper, to taste').flag).toBeUndefined();
  });
  it('amounts in words', () => {
    expect(p('a handful of parmesan')).toMatchObject({ qty: 1, unit: 'handful', item: 'parmesan', flag: 'guessed' });
    expect(p('pinch of salt')).toMatchObject({ qty: 1, unit: 'pinch', item: 'salt', flag: 'guessed' });
    expect(p('a lemon')).toMatchObject({ qty: 1, item: 'lemon' });
  });
  it('flags lines it cannot split as unparsed', () => {
    expect(p('---')).toMatchObject({ item: null, qty: null, flag: 'unparsed' });
    expect(p('2')).toMatchObject({ item: null, flag: 'unparsed' });
    expect(p('')).toMatchObject({ item: null, flag: 'unparsed' });
  });
  it('keeps the raw line', () => {
    expect(parseIngredient('  2   tbsp  olive oil ').raw).toBe('2 tbsp olive oil');
  });
});

describe('parseIngredientLines', () => {
  it('turns "For the sauce:" headings into groups', () => {
    const out = parseIngredientLines(['1 cup rice', 'For the sauce:', '2 tbsp soy sauce', '1 tsp sugar']);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ item: 'rice', grp: null });
    expect(out[1]).toMatchObject({ item: 'soy sauce', grp: 'Sauce' });
    expect(out[2]).toMatchObject({ item: 'sugar', grp: 'Sauce' });
  });
});

describe('formatting and scaling', () => {
  it.each([[1, '1'], [1.5, '1½'], [0.25, '¼'], [1 / 3, '⅓'], [2 / 3, '⅔'], [0.125, '⅛'], [2.99, '3'], [2.37, '2⅜'], [2.43, '2⅜'], [12.43, '12½'], [4.5, '4½']])(
    'formatQty(%s) = %s', (n, s) => expect(formatQty(n)).toBe(s),
  );
  it('formatQty snaps to a fraction within 0.07 and never shows 0 for a positive amount', () => {
    expect(formatQty(0.31)).toBe('⅓');
    expect(formatQty(0.03)).toBe('⅛');
    expect(formatQty(0.97)).toBe('1');
    expect(formatQty(10.3)).toBe('10½');
    expect(formatQty(10.8)).toBe('11');
    expect(formatQty(10.6)).toBe('10½');
  });
  it('metric grams and millilitres round by size', () => {
    expect(qtyText(283.33, 'g')).toBe('285 g');
    expect(qtyText(7.3, 'g')).toBe('7.5 g');
    expect(qtyText(0.1, 'ml')).toBe('0.5 ml');
    expect(qtyText(3, 'g')).toBe('3 g');
    expect(qtyText(42.6, 'ml')).toBe('43 ml');
    expect(qtyText(100, 'g')).toBe('100 g');
    expect(qtyText(997, 'g')).toBe('995 g');
    expect(qtyText(1234, 'ml')).toBe('1230 ml');
  });
  it('metric kilograms and litres keep at most 2 decimals with trailing zeros trimmed', () => {
    expect(qtyText(1.249, 'kg')).toBe('1.25 kg');
    expect(qtyText(0.4, 'l')).toBe('0.4 l');
    expect(qtyText(2, 'kg')).toBe('2 kg');
    expect(qtyText(0.001, 'kg')).toBe('0.01 kg');
  });
  it('imperial and volume units use the fraction formatter', () => {
    expect(qtyText(0.31, 'cup')).toBe('⅓ cup');
    expect(qtyText(0.31, 'tbsp')).toBe('⅓ tbsp');
    expect(qtyText(11.3, 'oz')).toBe('11½ oz');
    expect(qtyText(12.4, 'lb')).toBe('12½ lb');
    expect(qtyText(0.02, 'tsp')).toBe('⅛ tsp');
  });
  it('unitless amounts use the fraction formatter unless the item is a countable noun', () => {
    expect(qtyText(0.31, null)).toBe('⅓');
    expect(qtyText(1.33, null, 'egg')).toBe('1½');
    expect(qtyText(0.1, null, 'onion')).toBe('½');
    expect(qtyText(3.4, null, 'lemons')).toBe('3');
    expect(qtyText(1.33, null)).toBe('1⅓');
  });
  it('whole-item units round to the nearest ½ and to a whole from 3 up', () => {
    expect(qtyText(3.4, 'clove')).toBe('3 cloves');
    expect(qtyText(0.1, 'clove')).toBe('½ clove');
    expect(qtyText(1.33, 'can')).toBe('1½ cans');
    expect(qtyText(2.8, 'slice')).toBe('3 slices');
    expect(qtyText(2.2, 'sprig')).toBe('2 sprigs');
    expect(qtyText(1.3, 'pinch')).toBe('1½ pinches');
    expect(qtyText(2.5, 'bunch')).toBe('2½ bunches');
    expect(qtyText(1.6, normaliseUnit('packets'))).toBe('1½ packages');
  });
  it('qtyText joins quantity and unit with plural units', () => {
    expect(qtyText(1.5, 'lb')).toBe('1½ lb');
    expect(qtyText(2, 'cup')).toBe('2 cups');
    expect(qtyText(1, 'cup')).toBe('1 cup');
    expect(qtyText(3, null)).toBe('3');
    expect(qtyText(null, 'cup')).toBeNull();
  });
  it('scales by servings', () => {
    expect(scaleFactor(4, 6)).toBe(1.5);
    expect(scaleFactor(4, 2)).toBe(0.5);
    expect(scaleFactor(null, 6)).toBe(1);
    expect(scaleFactor(4, 0)).toBe(1);
    expect(scaleQty(1.5, 2)).toBe(3);
    expect(scaleQty(null, 2)).toBeNull();
    expect(qtyText(scaleQty(1, 1.5), 'cup')).toBe('1½ cups');
    expect(qtyText(scaleQty(0.5, 0.5), 'tsp')).toBe('¼ tsp');
  });
});

describe('canonicalItem', () => {
  it.each([['Onions', 'onion'], ['red onions', 'red onion'], ['large eggs', 'egg'], ['tomatoes', 'tomato'], ['berries', 'berry'], ['hummus', 'hummus'], ['molasses', 'molasses'], ['Chicken Breasts', 'chicken breast'], ['potatoes', 'potato'], ['boxes', 'box']])(
    '%s -> %s', (i, c) => expect(canonicalItem(i)).toBe(c),
  );
});

const L = (recipe: string, raw: string, factor = 1): ShopIngredient => {
  const p = parseIngredient(raw);
  return { raw, qty: p.qty, unit: p.unit, item: p.item, recipe, factor };
};

describe('combineGroceries', () => {
  it('sums the same item and unit, scaled, with "For:" recipes', () => {
    const lines = combineGroceries([L('Fajitas', '1 onion'), L('Chili', '2 onions'), L('Rigatoni', '1 onion, diced')]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ title: 'Onions ×4', qty: 4, unit: null, for: ['Fajitas', 'Chili', 'Rigatoni'], checked: true });
  });
  it('titles read "Flour 500 g" for measured items and merge g with kg', () => {
    const lines = combineGroceries([L('A', '300 g flour'), L('B', '200 g flour')]);
    expect(lines[0]!.title).toBe('Flour 500 g');
    const big = combineGroceries([L('A', '800 g flour'), L('B', '0.7 kg flour')]);
    expect(big[0]!.title).toBe('Flour 1.5 kg');
  });
  it('rounds whole items up (scaled 3/4 onion -> 1)', () => {
    expect(combineGroceries([L('A', '1 onion', 0.75)])[0]).toMatchObject({ qty: 1, title: 'Onion ×1' });
    expect(combineGroceries([L('A', '1 onion', 0.75), L('B', '2 onions', 1.5)])[0]).toMatchObject({ qty: 4 });
    expect(combineGroceries([L('A', '1 can black beans', 1.5)])[0]).toMatchObject({ qty: 2, title: 'Black beans 2 cans' });
    // measured amounts are not rounded
    expect(combineGroceries([L('A', '1 lb beef', 0.75)])[0]).toMatchObject({ qty: 0.75, title: 'Beef ¾ lb' });
  });
  it('keeps different units apart', () => {
    const lines = combineGroceries([L('A', '1 cup milk'), L('B', '200 ml milk')]);
    expect(lines.map((l) => l.title)).toEqual(['Milk 1 cup', 'Milk 200 ml']);
  });
  it('scales by each meal factor', () => {
    const lines = combineGroceries([L('A', '1 lb ground beef', 1.5), L('B', '1 lb ground beef', 0.5)]);
    expect(lines[0]).toMatchObject({ title: 'Ground beef 2 lb', qty: 2 });
  });
  it('one count item reads singular-with-count', () => {
    expect(combineGroceries([L('A', '1 red onion')])[0]!.title).toBe('Red onion ×1');
    expect(combineGroceries([L('A', '3 bell peppers')])[0]!.title).toBe('Bell peppers ×3');
    expect(combineGroceries([L('A', '2 tomatoes'), L('B', '1 tomato')])[0]!.title).toBe('Tomatoes ×3');
  });
  it('garlic cloves in both spellings combine', () => {
    const lines = combineGroceries([L('A', '4 garlic cloves, minced'), L('B', '2 cloves garlic')]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ title: 'Garlic 6 cloves', unit: 'clove', qty: 6 });
  });
  it('a line with no amount joins a line for the same item', () => {
    const lines = combineGroceries([L('A', 'sour cream'), L('B', '1 cup sour cream')]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ title: 'Sour cream 1 cup', for: expect.arrayContaining(['A', 'B']) });
    const alone = combineGroceries([L('A', 'sour cream')]);
    expect(alone[0]).toMatchObject({ title: 'Sour cream', qty: null, qty_text: null });
  });
  it('keeps unparsed lines as written', () => {
    const lines = combineGroceries([L('A', '---'), { raw: 'A packet of that thing', qty: null, unit: null, item: null, recipe: 'B', factor: 1 }]);
    const unp = lines.filter((l) => l.unparsed);
    expect(unp.map((l) => l.title)).toContain('A packet of that thing');
    expect(unp.every((l) => l.checked && !l.pantry)).toBe(true);
  });
  it('pantry staples start unticked, including plural/size variants and "salt and pepper"', () => {
    const lines = combineGroceries(
      [L('A', '2 tbsp olive oil'), L('A', '1 tsp cumin'), L('A', '1 onion'), L('A', '2 large eggs')],
      ['olive oil', 'cumin', 'egg'],
    );
    const by = Object.fromEntries(lines.map((l) => [l.item, l]));
    expect(by['olive oil']).toMatchObject({ pantry: true, checked: false });
    expect(by['cumin']).toMatchObject({ pantry: true, checked: false });
    expect(by['large eggs']).toMatchObject({ pantry: true, checked: false });
    expect(by['onion']).toMatchObject({ pantry: false, checked: true });
  });
  it('pantry matching ignores descriptors such as "ground" and "freshly ground"', () => {
    const lines = combineGroceries([L('A', '1 tsp ground cumin'), L('A', '1 tsp freshly ground coriander'), L('A', '1 cup peanut butter')], ['cumin', 'coriander', 'butter']);
    expect(lines.map((l) => l.pantry)).toEqual([true, true, false]); // peanut butter is not butter
  });
  it('oil, vinegar and mustard cover every variety; butter and milk only their own kinds', () => {
    const pantry = ['oil', 'vinegar', 'mustard', 'butter', 'milk', 'honey'];
    const pantryOf = (raw: string) => combineGroceries([L('A', raw)], pantry)[0]!.pantry;
    for (const raw of ['2 tbsp neutral oil', '1 tbsp white wine vinegar', '1 tsp whole grain mustard', '1/2 cup unsalted butter', '1 cup 2% milk', '1 cup whole milk', '1 tbsp honey']) {
      expect(pantryOf(raw), raw).toBe(true);
    }
    for (const raw of ['1 cup peanut butter', '1 can coconut milk', '1 cup buttermilk', '1 bunch mustard greens']) expect(pantryOf(raw), raw).toBe(false);
  });
  it('items already on the list are flagged and start unticked, quantities not merged', () => {
    const lines = combineGroceries([L('Fajitas', '3 limes'), L('Salmon', '2 limes'), L('A', '1 onion')], [], ['lime', 'Cheese']);
    const lime = lines.find((l) => l.item === 'limes')!;
    expect(lime).toMatchObject({ on_list: true, on_list_as: 'lime', in_cart: false, checked: false, title: 'Limes ×5', for: ['Fajitas', 'Salmon'] });
    expect(lines.find((l) => l.item === 'onion')).toMatchObject({ on_list: false, checked: true });
  });
  it('gives each line a stable key', () => {
    const a = combineGroceries([L('A', '1 onion')])[0]!.key;
    const b = combineGroceries([L('B', '3 onions')])[0]!.key;
    expect(a).toBe(b);
  });
});

const on = (title: string, done = false) => ({ name: taskItemName(title), title, done });
const R = (raw: string): ShopIngredient => ({ raw, qty: null, unit: null, item: null, recipe: 'A', factor: 1 });

describe('combineGroceries: hidden basics', () => {
  it.each([
    '1 tsp salt', 'salt', 'kosher salt', 'flaky sea salt', 'freshly ground black pepper', '1/2 tsp white pepper', 'ground pepper', 'salt and pepper',
    'salt and freshly ground black pepper', '2 cups water', 'cold water', 'warm water', 'hot water', 'boiling water', 'ice water', 'water',
  ])('%s is never listed', (raw) => {
    expect(combineGroceries([L('A', raw), L('A', '1 onion')], ['salt']).map((l) => l.item)).toEqual(['onion']);
  });
  it('drops unparsed basics too', () => {
    const lines = combineGroceries([R('Salt and pepper, to taste'), R('Pepper, to taste'), R('A packet of that thing')]);
    expect(lines.map((l) => l.title)).toEqual(['A packet of that thing']);
  });
  it('keeps look-alikes', () => {
    const items = combineGroceries([L('A', '1 bell pepper'), L('A', '1 cup coconut water'), L('A', '1 tsp pepper flakes')]).map((l) => l.item);
    expect(items).toEqual(['bell pepper', 'coconut water', 'pepper flakes']);
  });
});

describe('combineGroceries: matching the list', () => {
  const match = (ing: string, ...listed: ReturnType<typeof on>[]) => combineGroceries([L('A', ing)], [], listed)[0]!;
  it.each([
    ['1 cup cheddar', 'Old cheddar'], ['1 cup cream', 'Heavy cream'], ['2 cups milk', 'Whole milk'], ['1 lb chicken thighs', 'Boneless skinless chicken thighs'],
    ['1 cup old cheddar', 'Cheddar'], ['2 onions', 'Onions ×3'], ['1 cup shredded cheddar', 'Old cheddar'], ['1 tbsp olive oil', 'Extra-virgin olive oil'],
  ])('%s matches %s', (ing, title) => {
    expect(match(ing, on(title))).toMatchObject({ on_list: true, on_list_as: title, checked: false });
  });
  it.each([
    ['1 cup cream', 'Sour cream'], ['1 cup cream', 'Ice cream'], ['1 tsp pepper flakes', 'Bell pepper'], ['2 bell peppers', 'Pepper'], ['1 cup milk', 'Coconut milk'],
    ['1 cup sour cream', 'Cream'], ['1 tbsp oil', 'Olive oil'], ['1 cup rice', 'Rice noodles'],
  ])('%s does not match %s', (ing, title) => {
    expect(match(ing, on(title))).toMatchObject({ on_list: false, on_list_as: null, in_cart: false, checked: true });
  });
  it('an open item wins over a ticked one; a ticked one alone is in the cart', () => {
    expect(match('1 cup cream', on('Heavy cream', true), on('Cream'))).toMatchObject({ on_list_as: 'Cream', in_cart: false });
    expect(match('1 cup cream', on('Cream', true))).toMatchObject({ on_list: true, on_list_as: 'Cream', in_cart: true, checked: false });
  });
});

describe('combineGroceries: shopping amounts', () => {
  const title = (raw: string, f = 1) => combineGroceries([L('A', raw, f)])[0]!.title;
  it('rounds metric weights and volumes up to what a shop sells', () => {
    expect(title('3 g beef')).toBe('Beef 10 g');
    expect(title('85 g beef')).toBe('Beef 90 g');
    expect(title('230 g beef')).toBe('Beef 250 g');
    expect(title('100 g beef')).toBe('Beef 100 g');
    expect(title('990 g beef')).toBe('Beef 1 kg');
    expect(title('1030 g beef')).toBe('Beef 1.1 kg');
    expect(title('1.25 kg beef')).toBe('Beef 1.3 kg');
    expect(title('230 ml milk')).toBe('Milk 250 ml');
    expect(title('1200 ml milk')).toBe('Milk 1.2 l');
  });
  it('rounds lb to a quarter, oz to whole, cups to a quarter', () => {
    expect(title('1.1 lb beef')).toBe('Beef 1¼ lb');
    expect(title('5.2 oz cheese')).toBe('Cheese 6 oz');
    expect(title('1 cup milk', 1.1)).toBe('Milk 1¼ cups');
    expect(title('1 cup milk')).toBe('Milk 1 cup');
  });
  it('drops spoon quantities for shop items, keeps the item once', () => {
    const lines = combineGroceries([L('A', '2 tbsp tahini'), L('B', '1 tsp tahini'), L('B', 'tahini')]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ title: 'Tahini', qty: null, unit: null, qty_text: null, for: ['A', 'B'] });
  });
  it('pantry lines read as a package by keyword, or nothing', () => {
    const pantry = ['olive oil', 'cumin', 'flour', 'soy sauce', 'sesame seeds', 'baking powder', 'butter', 'honey'];
    const lines = combineGroceries(
      [L('A', '2 tbsp olive oil'), L('A', '1 cup olive oil'), L('A', '1 tsp ground cumin'), L('A', '2 cups flour'), L('A', '3 tbsp soy sauce'),
        L('A', '1 tbsp sesame seeds'), L('A', '2 tsp baking powder'), L('A', '1/2 cup butter'), L('A', '2 tbsp honey')],
      pantry,
    );
    const by = Object.fromEntries(lines.map((l) => [l.item, l]));
    expect(lines).toHaveLength(8);
    expect(by['olive oil']).toMatchObject({ title: 'Olive oil 1 bottle', qty_text: '1 bottle', unit: 'bottle', qty: 1, pantry: true, checked: false });
    expect(by['soy sauce']!.title).toBe('Soy sauce 1 bottle');
    expect(by['ground cumin']!.title).toBe('Ground cumin 1 jar');
    expect(by['sesame seeds']!.title).toBe('Sesame seeds 1 jar');
    expect(by['honey']!.title).toBe('Honey 1 jar');
    expect(by['flour']!.title).toBe('Flour 1 bag');
    expect(by['baking powder']!.title).toBe('Baking powder 1 bag');
    expect(by['butter']).toMatchObject({ title: 'Butter', qty: null, unit: null, qty_text: null });
  });
});

describe('taskItemName', () => {
  it.each([['Onions ×3', 'onions'], ['Flour 500 g', 'flour'], ['Garlic 4 cloves', 'garlic'], ['Limes', 'limes'], ['2 cups flour', 'flour'], ['Heavy cream', 'heavy cream']])(
    '%s -> %s', (t, n) => expect(taskItemName(t)).toBe(n),
  );
});

describe('parseDuration', () => {
  it.each([['PT15M', 15], ['PT1H', 60], ['PT1H30M', 90], ['P0DT1H', 60], ['P1DT2H', 1560], ['PT45S', 1], ['PT0M', null], ['15 minutes', null]])(
    '%s -> %s', (s, n) => expect(parseDuration(s)).toBe(n),
  );
  it('is null for non-strings', () => expect(parseDuration(undefined)).toBeNull());
});

describe('decodeEntities', () => {
  it('decodes named and numeric entities', () => expect(decodeEntities('Tom &amp; Jerry&#39;s &#x2013; &frac12; cup')).toBe("Tom & Jerry's – ½ cup"));
});

const page = (ld: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head></html>`;

describe('extractRecipe (JSON-LD)', () => {
  it('reads a Recipe inside @graph with HowToStep, image object and ISO durations', async () => {
    const html = page({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebPage', '@id': '#p' },
        { '@type': 'ImageObject', '@id': '#img', url: '/img/a.jpg' },
        {
          '@type': ['Recipe', 'Thing'], name: 'Tom &amp; Jerry&#39;s Stew', image: { '@id': '#img' }, prepTime: 'PT10M', totalTime: 'PT1H10M',
          recipeYield: ['6', '6 servings'], keywords: 'stew, Comfort Food', recipeCategory: ['Dinner'],
          recipeIngredient: ['1 1/2 lb beef', '2 tbsp oil'],
          recipeInstructions: [{ '@type': 'HowToStep', text: 'Brown the <b>beef</b>.' }, { '@type': 'HowToStep', name: 'Simmer' }],
        },
      ],
    });
    const r = await extractRecipe(html, 'https://www.site.example/stew');
    expect(r?.image_url).toBe('https://www.site.example/img/a.jpg');
    expect(r?.draft).toMatchObject({
      title: "Tom & Jerry's Stew", servings: 6, yield_text: null, prep_minutes: 10, cook_minutes: 60, source_site: 'site.example',
      source_url: 'https://www.site.example/stew', steps: ['Brown the beef.', 'Simmer'], tags: ['Dinner', 'Stew', 'Comfort Food'],
    });
    expect(r?.draft.ingredients[0]).toMatchObject({ qty: 1.5, unit: 'lb', item: 'beef' });
  });
  it('flattens HowToSection and splits a plain-text instruction string', async () => {
    const sec = await extractRecipe(
      page({ '@type': 'Recipe', name: 'A', recipeIngredient: ['1 egg'], recipeInstructions: [{ '@type': 'HowToSection', name: 'Prep', itemListElement: [{ '@type': 'HowToStep', text: 'One' }, { '@type': 'HowToStep', text: 'Two' }] }, { '@type': 'HowToStep', text: 'Three' }] }),
      'https://x.example/a',
    );
    expect(sec?.draft.steps).toEqual(['One', 'Two', 'Three']);
    const txt = await extractRecipe(page({ '@type': 'Recipe', name: 'A', recipeIngredient: ['1 egg'], recipeInstructions: 'Mix.\nBake.' }), 'https://x.example/a');
    expect(txt?.draft.steps).toEqual(['Mix.', 'Bake.']);
  });
  it('treats "24 cookies" as what the recipe makes, not servings', async () => {
    const r = await extractRecipe(page({ '@type': 'Recipe', name: 'Cookies', recipeYield: '24 cookies', recipeIngredient: ['1 egg'] }), 'https://x.example/c');
    expect(r?.draft).toMatchObject({ servings: 24, yield_text: '24 cookies' });
  });
  it('finds a recipe in a top-level array, skips broken blocks, and returns null with none', async () => {
    const html = `<script type="application/ld+json">{oops</script><script type="application/ld+json">${JSON.stringify([{ '@type': 'Recipe', name: 'B', recipeIngredient: ['1 egg'] }])}</script>`;
    expect((await extractRecipe(html, 'https://x.example/b'))?.draft.title).toBe('B');
    expect(await extractRecipe('<html><body>nothing</body></html>', 'https://x.example/')).toBeNull();
    expect(await extractRecipe(page({ '@type': 'Article', name: 'Not a recipe' }), 'https://x.example/')).toBeNull();
  });
  it('derives cook time from totalTime when cookTime is missing', async () => {
    const r = await extractRecipe(page({ '@type': 'Recipe', name: 'C', prepTime: 'PT15M', totalTime: 'PT55M', recipeIngredient: ['1 egg'] }), 'https://x.example/c');
    expect(r?.draft.cook_minutes).toBe(40);
  });
});

describe('PageFetcher limits', () => {
  it.each([
    ['ftp://a.example.com/x', 'scheme_not_allowed'], ['http://a.example.com:8080/x', 'port_not_allowed'], ['https://user:pw@a.example.com/', 'credentials_not_allowed'],
    ['http://127.0.0.1/', 'host_not_allowed'], ['http://localhost/', 'host_not_allowed'], ['http://printer.local/', 'host_not_allowed'], ['not a url', 'invalid_url'],
    ['http://localhost./', 'host_not_allowed'], ['http://foo.internal./', 'host_not_allowed'], ['http://printer.intranet/', 'host_not_allowed'],
  ])('refuses %s', (u, why) => expect(() => checkFetchUrl(u)).toThrow(new FetchRefused(why)));
  it('allows ports 80 and 443', () => {
    expect(checkFetchUrl('http://a.example.com:80/x').hostname).toBe('a.example.com');
    expect(checkFetchUrl('https://a.example.com:443/x').hostname).toBe('a.example.com');
  });
  it('follows at most 3 redirects, re-checking each hop', async () => {
    let n = 0;
    const loop = (async () => new Response(null, { status: 302, headers: { location: `https://a.example.com/${++n}` } })) as unknown as typeof fetch;
    await expect(safeGet('https://a.example.com/0', { max: 1000, accept: '*/*', fetchImpl: loop })).rejects.toThrow('too_many_redirects');
    expect(n).toBe(4);
    const toPrivate = (async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } })) as unknown as typeof fetch;
    await expect(safeGet('https://a.example.com/', { max: 1000, accept: '*/*', fetchImpl: toPrivate })).rejects.toThrow('host_not_allowed');
  });
  it('caps the body at the limit', async () => {
    const big = (async () => new Response(new Uint8Array(5000))) as unknown as typeof fetch;
    await expect(safeGet('https://a.example.com/', { max: 1000, accept: '*/*', fetchImpl: big })).rejects.toThrow('too_large');
  });
  it('returns html and an image, and a missing image is null', async () => {
    const f = new FetchPageFetcher((async (u: string) =>
      u.endsWith('.jpg')
        ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
        : new Response('<html>ok</html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })) as unknown as typeof fetch);
    expect(await f.fetch('https://a.example.com/r')).toMatchObject({ status: 200, html: '<html>ok</html>' });
    expect(await f.fetchImage('https://a.example.com/a.jpg')).toMatchObject({ mime: 'image/jpeg' });
    expect(await new FetchPageFetcher((async () => new Response('', { status: 404 })) as unknown as typeof fetch).fetchImage('https://a.example.com/a.jpg')).toBeNull();
  });
  it('rejects non-html pages', async () => {
    const f = new FetchPageFetcher((async () => new Response('{}', { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch);
    await expect(f.fetch('https://a.example.com/r')).rejects.toThrow('not_html');
  });
});

describe('model output validation', () => {
  const good = { title: 'T', servings: 4, ingredients: [{ raw: '1 cup rice', qty: '1/2', unit: 'cup', item: 'rice', note: null }], steps: ['Cook.'] };
  it('accepts valid output and coerces quoted amounts', async () => {
    const d = await validateWithRetry(async () => good);
    expect(d.ingredients[0]).toMatchObject({ qty: 0.5, grp: null });
    expect(d.tags).toEqual([]);
  });
  it('retries once on bad output, then succeeds', async () => {
    let calls = 0;
    const d = await validateWithRetry(async () => (++calls === 1 ? { nope: true } : JSON.stringify(good)));
    expect(calls).toBe(2);
    expect(d.title).toBe('T');
  });
  it('strips a ```json fence and gives up after the second failure', async () => {
    expect((await validateWithRetry(async () => `\`\`\`json\n${JSON.stringify(good)}\n\`\`\``)).title).toBe('T');
    let calls = 0;
    await expect(validateWithRetry(async () => { calls++; return 'not json'; })).rejects.toThrow();
    expect(calls).toBe(2);
  });
  it('WorkersAiExtractor unwraps {response} and passes the source url', async () => {
    const ai = { calls: 0, async run() { this.calls++; return { response: good }; } };
    const d = await new WorkersAiExtractor(ai).fromCaption('caption', 'https://tiktok.example/x');
    expect(d).toMatchObject({ title: 'T', source_url: 'https://tiktok.example/x' });
    expect(ai.calls).toBe(1);
  });
});
