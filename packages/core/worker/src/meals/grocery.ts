import type { GroceryLine } from '@fd/shared';
import {
  canonicalItem, canonicalUnitItem, isHiddenBasic, itemsMatch, normaliseUnit, parseIngredient, pluralItem, qtyText, scaleQty, sentenceCase,
  singularWord,
} from './ingredient.ts';

/** A recipe line to shop for, with the factor that scales it to the meal's servings. */
export interface ShopIngredient {
  raw: string;
  qty: number | null;
  unit: string | null;
  item: string | null;
  recipe: string;
  factor: number;
}

/** Metric units that are summed together by converting to a base unit. */
const BASE: Record<string, { base: string; mult: number }> = {
  g: { base: 'g', mult: 1 }, kg: { base: 'g', mult: 1000 }, ml: { base: 'ml', mult: 1 }, l: { base: 'ml', mult: 1000 },
};

/** Things bought whole: a combined 2¾ comes out as 3. */
const WHOLE_UNITS = new Set(['can', 'jar', 'bottle', 'package', 'bunch', 'head', 'block', 'ball', 'fillet', 'stick', 'clove']);

/** Counts in the plain-word items: "Onions ×3". */
export const times = (n: number) => `×${qtyText(n, null)}`;

/** A grocery-list item to compare against: its item name (see `taskItemName`), its title as listed, and whether it is ticked. */
export interface OnListItem {
  name: string;
  title: string;
  done: boolean;
}

interface Group {
  key: string;
  canon: string;
  name: string;
  unit: string | null;
  qty: number | null;
  for: string[];
  raw: string | null;
}

const DESCRIPTORS = /^(?:freshly ground|ground|dried|dry|fresh|kosher|sea|extra[- ]virgin|toasted|crushed|flaky|coarse|fine|table|granulated|whole|unsalted|salted|softened|melted|skim|skimmed|low[- ]fat|reduced[- ]fat|\d+(?:\.\d+)?%)\s+/;
/** Pantry comparison key: "freshly ground black pepper" and "pepper" differ only by a descriptor, so strip those. */
const pantryKey = (item: string) => {
  let s = canonicalItem(item);
  while (DESCRIPTORS.test(s)) s = s.replace(DESCRIPTORS, '');
  return singularWord(s);
};

/** Staples that stand for every variety: "oil" covers "neutral oil". Not butter or milk ("peanut butter", "coconut milk"). */
const ANY_VARIETY = ['oil', 'vinegar', 'mustard'];

/** What to buy for a pantry staple, by keyword: the item itself is usually already at home, so only say which package. */
const BAG = /\b(?:flour|sugar|baking|cornmeal|breadcrumb|cornstarch|yeast|cocoa)/;
const BOTTLE = /\b(?:oil|sauce|vinegar|syrup|extract|wine|sriracha|ketchup|tamari|spray)\b/;
const JAR = /\b(?:cumin|coriander|paprika|cayenne|cinnamon|nutmeg|ginger|turmeric|oregano|thyme|rosemary|basil|bay|seasoning|masala|allspice|cloves?|cardamom|powder|flakes?|seeds?|mustard|mayonnaise|honey|spice|curry|pepper)\b/;
function packageFor(canon: string): string | null {
  if (BAG.test(canon)) return 'bag';
  if (BOTTLE.test(canon)) return 'bottle';
  if (JAR.test(canon)) return 'jar';
  return null;
}

/** Shopping-sized amount: round up to what a shop sells, in steps that suit the unit. */
const ceilTo = (n: number, step: number) => Math.ceil(n / step - 1e-6) * step;

/** Display text of a combined quantity, rounded up to shopping amounts ("1500 g" -> "1.5 kg", "230 g" -> "250 g"). */
function amount(g: Group, pantry: boolean): { text: string | null; unit: string | null; qty: number | null } {
  if (pantry) {
    const pkg = packageFor(g.canon);
    return pkg ? { text: qtyText(1, pkg), unit: pkg, qty: 1 } : { text: null, unit: null, qty: null };
  }
  if (g.qty === null || g.unit === 'tsp' || g.unit === 'tbsp') return { text: null, unit: null, qty: null };
  let { qty, unit } = g;
  if (unit === null || WHOLE_UNITS.has(unit)) qty = Math.ceil(qty - 0.01);
  else if (unit === 'g' || unit === 'ml') {
    const big = qty >= 1000;
    qty = big ? ceilTo(qty, 100) : qty < 100 ? ceilTo(qty, 10) : ceilTo(qty, 50);
    if (big || qty >= 1000) [qty, unit] = [Math.round(qty / 100) / 10, unit === 'g' ? 'kg' : 'l'];
  } else if (unit === 'lb') qty = ceilTo(qty, 0.25);
  else if (unit === 'oz') qty = Math.ceil(qty - 0.01);
  else if (unit === 'cup') qty = ceilTo(qty, 0.25);
  return { text: unit ? qtyText(qty, unit) : times(qty), unit, qty };
}

/** The titles read "Onions ×3", "Flour 500 g", "Garlic 4 cloves", "Sour cream". */
function titleFor(g: Group, a: ReturnType<typeof amount>): string {
  const name = sentenceCase(a.unit === null && a.qty !== null && a.qty !== 1 ? pluralItem(g.name) : g.name);
  return a.text ? `${name} ${a.text}` : name;
}

/**
 * Combines recipe lines into grocery lines.
 * - Same item and unit are summed after scaling by each meal's factor (g/kg and ml/l are converted).
 * - A line without a quantity joins a line for the same item when there is one.
 * - Lines that did not parse are kept as written, each as its own line.
 * - Salt, pepper and plain water are left out entirely (never listed, no note).
 * - Quantities are shopping amounts (see `amount`): spoons are dropped, pantry staples read "1 bottle" / "1 jar" / "1 bag".
 * - `pantry` items (normalised item names) start unticked; so do `onList` items (tasks already on the grocery list, matched loosely
 *   by `itemsMatch`; an open one wins over a ticked one, which is flagged `in_cart`). Their quantities are not merged.
 */
export function combineGroceries(lines: ShopIngredient[], pantry: Iterable<string> = [], onList: Iterable<string | OnListItem> = []): GroceryLine[] {
  const pantrySet = new Set([...pantry].map(pantryKey));
  const listed = [...onList].map((o) => (typeof o === 'string' ? { name: o, title: o, done: false } : o));
  const inStock = (key: string) => pantrySet.has(key) || ANY_VARIETY.some((v) => pantrySet.has(v) && key.endsWith(` ${v}`));
  const isPantry = (canon: string) => canon.split(/ and /).every((p) => inStock(pantryKey(p)));
  /** The list item an ingredient matches: an open one wins over a ticked one. */
  const findOnList = (canon: string) => listed.find((o) => !o.done && itemsMatch(canon, o.name)) ?? listed.find((o) => o.done && itemsMatch(canon, o.name));
  const groups = new Map<string, Group>();
  const order: string[] = [];
  const out = new Map<string, GroceryLine>();

  const add = (g: Group, recipe: string) => {
    if (!g.for.includes(recipe)) g.for.push(recipe);
  };

  for (const ing of lines) {
    if (isHiddenBasic(ing.item ?? ing.raw)) continue;
    if (!ing.item) {
      // unparsed: as written, one line per recipe line
      const key = `raw|${ing.raw.toLowerCase()}`;
      let g = groups.get(key);
      if (!g) {
        g = { key, canon: '', name: ing.raw, unit: null, qty: null, for: [], raw: ing.raw };
        groups.set(key, g);
        order.push(key);
      }
      add(g, ing.recipe);
      continue;
    }
    const c = canonicalUnitItem(ing.item, normaliseUnit(ing.unit) ?? ing.unit);
    const canon = canonicalItem(c.item!);
    let unit = c.unit;
    let qty = scaleQty(ing.qty, ing.factor);
    // spoons mean nothing at the store, and a pantry staple is bought by the package: only the item is kept
    if (qty !== null && (isPantry(canon) || unit === 'tsp' || unit === 'tbsp')) [qty, unit] = [null, null];
    if (qty !== null && unit && BASE[unit]) {
      qty *= BASE[unit]!.mult;
      unit = BASE[unit]!.base;
    }
    const key = `${canon}|${qty === null ? '' : unit ?? ''}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, canon, name: c.item!, unit, qty: null, for: [], raw: null };
      groups.set(key, g);
      order.push(key);
    }
    if (qty !== null) g.qty = (g.qty ?? 0) + qty;
    add(g, ing.recipe);
  }

  // quantity-less groups fold into a group for the same item that has one
  for (const key of [...order]) {
    const g = groups.get(key)!;
    if (g.raw !== null || g.qty !== null) continue;
    const host = order.map((k) => groups.get(k)!).find((h) => h !== g && h.raw === null && h.canon === g.canon && h.qty !== null);
    if (!host) continue;
    for (const r of g.for) add(host, r);
    groups.delete(key);
    order.splice(order.indexOf(key), 1);
  }

  for (const key of order) {
    const g = groups.get(key)!;
    if (g.raw !== null) {
      const unp = g.raw;
      out.set(key, {
        key, item: unp, unit: null, qty: null, title: unp, qty_text: null, unparsed: true, for: g.for,
        pantry: false, on_list: false, on_list_as: null, in_cart: false, checked: true,
      });
      continue;
    }
    const inPantry = isPantry(g.canon);
    const a = amount(g, inPantry);
    const hit = findOnList(g.canon);
    out.set(key, {
      key, item: g.name, unit: a.unit, qty: a.qty, title: titleFor(g, a), qty_text: a.text, unparsed: false, for: g.for,
      pantry: inPantry, on_list: !!hit, on_list_as: hit?.title ?? null, in_cart: !!hit?.done, checked: !inPantry && !hit,
    });
  }
  return [...out.values()];
}

/** "Onions ×3", "Flour 500 g", "2 cups flour" (a task title) -> the item name, to spot "already on the list". */
export function taskItemName(title: string): string {
  let t = title.trim().toLowerCase().replace(/(?:\s*×|\s+x)\s*\d+(?:\.\d+)?$/, '');
  t = t.replace(/\s+[\d½¼¾⅓⅔⅛./-]+\s*(?:[a-z]{1,8}\.?)?$/, ''); // trailing "500 g", "1½ lb", "4 cloves"
  return parseIngredient(t).item ?? t;
}
