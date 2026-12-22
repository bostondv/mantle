import type { DraftFlag, DraftIngredient } from '@fd/shared';

/**
 * Ingredient line parser, unit normalisation, scaling and quantity formatting (plan section 5).
 * Pure functions, no I/O.
 */

const VULGAR: Record<string, number> = {
  '¼': 0.25, '½': 0.5, '¾': 0.75, '⅐': 1 / 7, '⅑': 1 / 9, '⅒': 0.1, '⅓': 1 / 3, '⅔': 2 / 3,
  '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
};
const VULGAR_CLASS = Object.keys(VULGAR).join('');

/** word -> normalised unit. Matched case-insensitively, trailing "." and plural handled by the table itself. */
const UNIT_ALIASES: Record<string, string> = {};
const addUnits = (norm: string, ...words: string[]) => {
  UNIT_ALIASES[norm] = norm;
  for (const w of words) UNIT_ALIASES[w] = norm;
};
addUnits('tsp', 'tsps', 'teaspoon', 'teaspoons', 'tspn', 'tspns');
addUnits('tbsp', 'tbsps', 'tbs', 'tablespoon', 'tablespoons', 'tbl', 'tbls', 'tbspn');
addUnits('cup', 'cups', 'c');
addUnits('g', 'gram', 'grams', 'gr', 'gm');
addUnits('kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms');
addUnits('ml', 'mls', 'milliliter', 'milliliters', 'millilitre', 'millilitres');
addUnits('l', 'liter', 'liters', 'litre', 'litres');
addUnits('oz', 'ounce', 'ounces');
addUnits('lb', 'lbs', 'pound', 'pounds');
addUnits('qt', 'quart', 'quarts');
addUnits('pt', 'pint', 'pints');
addUnits('gal', 'gallon', 'gallons');
addUnits('clove', 'cloves');
addUnits('can', 'cans', 'tin', 'tins');
addUnits('pinch', 'pinches');
addUnits('dash', 'dashes');
addUnits('bunch', 'bunches');
addUnits('slice', 'slices');
addUnits('sprig', 'sprigs');
addUnits('stalk', 'stalks');
addUnits('head', 'heads');
addUnits('package', 'packages', 'pkg', 'pkgs', 'packet', 'packets');
addUnits('jar', 'jars');
addUnits('bottle', 'bottles');
addUnits('block', 'blocks');
addUnits('ball', 'balls');
addUnits('stick', 'sticks');
addUnits('piece', 'pieces');
addUnits('sheet', 'sheets');
addUnits('fillet', 'fillets', 'filet', 'filets');
addUnits('handful', 'handfuls');

/** Units that read as plural with a count ("2 cups", "4 cloves"). Abbreviations stay as they are. */
const PLURAL_UNITS: Record<string, string> = {
  cup: 'cups', clove: 'cloves', can: 'cans', pinch: 'pinches', dash: 'dashes', bunch: 'bunches', slice: 'slices',
  sprig: 'sprigs', stalk: 'stalks', head: 'heads', package: 'packages', jar: 'jars', bottle: 'bottles', block: 'blocks',
  ball: 'balls', stick: 'sticks', piece: 'pieces', sheet: 'sheets', fillet: 'fillets', handful: 'handfuls',
};

/** Normalised unit for a word ("Tablespoons." -> "tbsp"), or null when it is not a unit. */
export function normaliseUnit(word: string | null | undefined): string | null {
  if (!word) return null;
  const w = word.trim().toLowerCase().replace(/\.$/, '');
  if (w === 'fl oz' || w === 'fl. oz' || w === 'fluid ounce' || w === 'fluid ounces') return 'fl oz';
  return UNIT_ALIASES[w] ?? null;
}

export function unitLabel(unit: string, qty: number | null): string {
  return qty !== null && qty > 1 && PLURAL_UNITS[unit] ? PLURAL_UNITS[unit]! : unit;
}

const NUM = String.raw`(?:\d+[ -]\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?(?: ?[${VULGAR_CLASS}])?|\.\d+|[${VULGAR_CLASS}])`;

/** Parses "1½", "1 ½", "1 1/2", "1-1/2", "3/4", "0.5", ".5", "½". Null when not a number. */
export function parseNumber(s: string): number | null {
  const t = s.trim();
  let m = /^(\d+)[ -](\d+)\/(\d+)$/.exec(t);
  if (m) return Number(m[2]) / Number(m[3]) > 0 ? Number(m[1]) + Number(m[2]) / Number(m[3]) : null;
  m = /^(\d+)\/(\d+)$/.exec(t);
  if (m) return Number(m[2]) === 0 ? null : Number(m[1]) / Number(m[2]);
  m = new RegExp(`^(\\d+(?:\\.\\d+)?)? ?([${VULGAR_CLASS}])?$`).exec(t);
  if (m && (m[1] || m[2])) return Number(m[1] ?? 0) + (m[2] ? VULGAR[m[2]]! : 0);
  m = /^\.(\d+)$/.exec(t);
  if (m) return Number(`0.${m[1]}`);
  return null;
}

const RANGE = new RegExp(String.raw`^(${NUM})\s*(?:-|–|—|to|or)\s*(${NUM})(?![\w/])`, 'i');
const LEADING_NUM = new RegExp(String.raw`^(${NUM})(?![\d/])`);

const TO_TASTE = /\b(to taste|as needed|as required|for (?:serving|garnish|frying|greasing))\b/i;

export interface ParsedIngredient extends DraftIngredient {
  /** the line itself carries no ingredient (a heading such as "For the sauce:") */
  heading?: string;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Strips "(optional)" style parentheticals out of the item into notes. Returns [item, extra notes]. */
function splitParens(s: string): [string, string[]] {
  const notes: string[] = [];
  const item = s.replace(/\(([^()]*)\)/g, (_m, inner: string) => {
    if (inner.trim()) notes.push(inner.trim());
    return ' ';
  });
  return [clean(item), notes];
}

/** Garlic cloves are written both ways; normalise to unit "clove" so lines combine. */
export function canonicalUnitItem(item: string | null, unit: string | null): { item: string | null; unit: string | null } {
  if (item && !unit) {
    const m = /^(garlic) cloves?$/.exec(item.toLowerCase());
    if (m) return { item: 'garlic', unit: 'clove' };
  }
  return { item, unit };
}

/** One ingredient line -> qty/unit/item/note. Lines without a usable item are flagged 'unparsed'. */
export function parseIngredient(rawLine: string): ParsedIngredient {
  const raw = clean(rawLine.replace(/[   ]/g, ' '));
  const base: ParsedIngredient = { raw, qty: null, unit: null, item: null, note: null, grp: null };
  if (!raw) return { ...base, flag: 'unparsed' };
  // "For the sauce:" headings
  if (/:$/.test(raw) && raw.length <= 60) return { ...base, heading: raw.replace(/:$/, '').replace(/^for (the )?/i, '').trim(), flag: undefined };

  // "unit(s)", "tomato(es)": the plural suffix is part of the word, not a note
  let rest = raw.replace(/^[-*•·▢☐□]\s*/, '').replace(/([a-z])\((?:s|es)\)/gi, '$1');
  let qty: number | null = null;
  let flag: DraftFlag | undefined;
  const notes: string[] = [];

  const mixed = /^\d+[ -]\d+\/\d+/.test(rest); // "1-1/2 cups" is one number, not a range
  const range = mixed ? null : RANGE.exec(rest);
  if (range) {
    const lo = parseNumber(range[1]!);
    const hi = parseNumber(range[2]!);
    if (lo !== null && hi !== null) {
      // buy for the top of the range, and ask the reviewer to look
      qty = Math.max(lo, hi);
      flag = 'guessed';
      rest = rest.slice(range[0].length).trim();
    }
  }
  if (qty === null) {
    const m = LEADING_NUM.exec(rest);
    if (m) {
      const n = parseNumber(m[1]!);
      if (n !== null) {
        qty = n;
        rest = rest.slice(m[0].length).trim();
      }
    }
  }

  // "1 (14 oz) can tomatoes" and "1 can (14 oz) tomatoes"
  let lead: RegExpExecArray | null;
  while ((lead = /^\(([^()]*)\)\s*/.exec(rest))) {
    notes.push(lead[1]!.trim());
    rest = rest.slice(lead[0].length);
  }

  let unit: string | null = null;
  if (qty !== null) {
    const words = rest.split(' ');
    const two = normaliseUnit(`${words[0]} ${words[1] ?? ''}`);
    const first = normaliseUnit(words[0]);
    if (two === 'fl oz') {
      unit = two;
      rest = words.slice(2).join(' ');
    } else if (first && words.length > 1) {
      unit = first;
      rest = words.slice(1).join(' ');
    } else if (/^units?$/i.test(words[0]!) && words.length > 1) {
      rest = words.slice(1).join(' '); // meal kits count with "unit": it is just the count
    }
    rest = rest.replace(/^of\s+/i, '');
    while ((lead = /^\(([^()]*)\)\s*/.exec(rest))) {
      notes.push(lead[1]!.trim());
      rest = rest.slice(lead[0].length);
    }
  } else {
    // "a handful of parmesan", "pinch of salt": an amount in words, guessed
    const m = /^(?:(?:a|an|some)\s+)?(pinch|dash|handful|knob|sprig|bunch)(?:es)?\s+(?:of\s+)?(.+)$/i.exec(rest);
    const art = /^(?:a|an)\s+(.+)$/i.exec(rest);
    if (m) {
      qty = 1;
      unit = normaliseUnit(m[1]) ?? (m[1]!.toLowerCase() === 'knob' ? 'piece' : null);
      rest = m[2]!;
      flag = 'guessed';
    } else if (art) {
      qty = 1;
      rest = art[1]!;
    }
  }

  // item, then ", note" (first comma outside parentheses)
  let item = rest;
  let note = '';
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      item = rest.slice(0, i);
      note = rest.slice(i + 1);
      break;
    }
  }
  const [itemNoParens, parenNotes] = splitParens(item);
  notes.push(...parenNotes);
  if (note.trim()) notes.push(clean(note));
  item = itemNoParens.replace(/^[-–—:;.\s]+|[-–—:;.\s]+$/g, '').toLowerCase();

  // an item that is only a number, empty, or a long sentence cannot be used
  if (!item || /^[\d\W]+$/.test(item) || item.split(' ').length > 12) {
    return { ...base, flag: 'unparsed' };
  }

  const canon = canonicalUnitItem(item, unit);
  const out: ParsedIngredient = {
    raw, qty, unit: canon.unit, item: canon.item, note: notes.length ? notes.join('; ') : null, grp: null,
  };
  if (flag) out.flag = flag;
  else if (qty === null && !TO_TASTE.test(raw)) out.flag = 'missing';
  return out;
}

/** True for lines that were not split into quantity and item. */
export const isUnparsed = (i: { item: string | null; qty: number | null }) => i.item === null;

/**
 * A recipe's lines, in order. "For the sauce:" headings set `grp` for the lines that follow, and a recipe-level
 * "To serve" style group on a line (", to serve") is left in its note.
 */
/** A group name as shown: no "For the", no colon, Title Case when the source shouted it (KEBABS), at most 40 characters. Null when empty. */
export function groupName(raw: string): string | null {
  let h = raw.replace(/[:：]\s*$/, '').replace(/^for (the )?/i, '').trim();
  if (!h) return null;
  if (h === h.toUpperCase() || h === h.toLowerCase()) h = h.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
  else h = h.charAt(0).toUpperCase() + h.slice(1);
  return h.slice(0, 40);
}

export function parseIngredientLines(lines: string[]): DraftIngredient[] {
  const out: DraftIngredient[] = [];
  let grp: string | null = null;
  for (const line of lines) {
    const p = parseIngredient(line);
    if (p.heading !== undefined) {
      grp = groupName(p.heading);
      continue;
    }
    if (!p.raw) continue;
    const { heading: _h, ...rest } = p;
    out.push({ ...rest, grp });
  }
  return out;
}

// ---- singular / plural ------------------------------------------------------------------------------------

const UNCOUNTABLE = /(?:ss|us|is)$/;
const IRREGULAR_SINGULAR: Record<string, string> = {
  leaves: 'leaf', loaves: 'loaf', halves: 'half', knives: 'knife', potatoes: 'potato', tomatoes: 'tomato', mangoes: 'mango',
  anchovies: 'anchovy', berries: 'berry', cherries: 'cherry', radishes: 'radish', peaches: 'peach', sandwiches: 'sandwich',
  dishes: 'dish', couscous: 'couscous', hummus: 'hummus', asparagus: 'asparagus', molasses: 'molasses', swiss: 'swiss',
  citrus: 'citrus', lemongrass: 'lemongrass', watercress: 'watercress', bass: 'bass', grits: 'grits', oats: 'oats',
};

/** Singular form of a single word (only for matching and combining, never shown). */
export function singularWord(w: string): string {
  if (IRREGULAR_SINGULAR[w]) return IRREGULAR_SINGULAR[w]!;
  if (w.length < 4 || UNCOUNTABLE.test(w)) return w;
  if (/(?:ches|shes|xes|sses|zes)$/.test(w)) return w.slice(0, -2);
  if (/[^aeiou]ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

const SIZE_WORDS = /^(?:extra[- ]large|extra[- ]small|large|medium|small|big|jumbo|fresh|freshly|ripe|whole|raw|organic)\s+/;

/**
 * Key used to combine and compare items: lowercase, size and freshness words dropped, last word singular
 * ("Large Red Onions" -> "red onion"). The shown name is kept separately.
 */
export function canonicalItem(item: string): string {
  let s = item.toLowerCase().replace(/\s+/g, ' ').trim();
  while (SIZE_WORDS.test(s)) s = s.replace(SIZE_WORDS, '');
  const words = s.split(' ');
  words[words.length - 1] = singularWord(words[words.length - 1]!);
  return words.join(' ');
}

/** Plural of an item name for "Onions ×3" titles. Leaves already-plural names alone. */
export function pluralWord(w: string): string {
  if (IRREGULAR_SINGULAR[w]) return w; // already plural (potatoes) or uncountable
  if (/(?:s|x|z|ch|sh)$/.test(w)) return /s$/.test(w) ? w : `${w}es`;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(?:tomato|potato|mango)$/.test(w)) return `${w}es`;
  if (/(?:leaf)$/.test(w)) return `${w.slice(0, -1)}ves`;
  return `${w}s`;
}

export function pluralItem(item: string): string {
  const words = item.split(' ');
  words[words.length - 1] = pluralWord(words[words.length - 1]!);
  return words.join(' ');
}

// ---- quantities ---------------------------------------------------------------------------------------------

const FRACTIONS: [number, string][] = [
  [0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, ''],
];

/**
 * Volume and weight in imperial or unitless amounts: 1.5 -> "1½", 0.31 -> "⅓", 2.37 -> "2⅜", 2 -> "2".
 * Snaps to the nearest fraction within 0.07 (the widest gap in FRACTIONS is 0.125, so every amount snaps).
 * Above 10 it rounds to the nearest ½. Never 0 for a positive amount (smallest is ⅛).
 */
export function formatQty(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n === 0) return '0';
  const v = n >= 10 ? Math.round(n * 2) / 2 : n;
  let whole = Math.floor(v);
  const frac = v - whole;
  let best = FRACTIONS[0]!;
  for (const f of FRACTIONS) if (Math.abs(f[0] - frac) < Math.abs(best[0] - frac)) best = f;
  if (best[0] === 1) whole += 1;
  else if (whole === 0 && best[0] === 0) best = FRACTIONS[1]!;
  return `${whole || ''}${best[0] === 1 ? '' : best[1]}`;
}

const METRIC = new Set(['g', 'kg', 'ml', 'l']);

/**
 * Units counted as whole items: "2 cloves", "1½ cans". "packet" normalises to "package".
 * Unitless amounts count as items only when the item name is a countable noun (eggs, onions...).
 */
const WHOLE_UNITS = new Set(['egg', 'clove', 'can', 'piece', 'slice', 'sprig', 'stalk', 'bunch', 'head', 'packet', 'package', 'pinch']);
const COUNT_ITEM = /\b(eggs?|onions?|apples?|lemons?|limes?|potato(?:es)?|tomato(?:es)?|avocados?|oranges?|carrots?|shallots?|bananas?)\b/i;

/** Metric amounts: g and ml step by size (7.3 -> "7.5", 283.33 -> "285", 1234 -> "1230"); kg and l keep 2 decimals. */
function metricText(n: number, unit: string): string {
  if (unit === 'kg' || unit === 'l') {
    const r = Math.round(n * 100) / 100;
    return String(r > 0 ? r : 0.01);
  }
  if (n < 10) return String(Math.max(0.5, Math.round(n * 2) / 2));
  if (n < 100) return String(Math.round(n));
  if (n < 1000) return String(Math.round(n / 5) * 5);
  return String(Math.round(n / 10) * 10);
}

/** Whole-item amounts round to the nearest ½ (never below ½), and to the nearest whole from 3 up. */
function countText(n: number): string {
  if (n < 0.5) return formatQty(0.5);
  if (n >= 3) return formatQty(Math.round(n));
  return formatQty(Math.round(n * 2) / 2);
}

/** "1½ lb", "3", "2 cups": quantity and unit, null without a quantity. `item` only matters for unitless counts. */
export function qtyText(qty: number | null, unit: string | null, item?: string | null): string | null {
  if (qty === null) return null;
  let q: string;
  if (unit && METRIC.has(unit)) q = metricText(qty, unit);
  else if (unit ? WHOLE_UNITS.has(unit) : item && COUNT_ITEM.test(item)) q = countText(qty);
  else q = formatQty(qty);
  if (!q || q === '0' && qty !== 0) return null;
  return unit ? `${q} ${unitLabel(unit, qty)}` : q;
}

/** Scaled quantity: null stays null. */
export function scaleQty(qty: number | null, factor: number): number | null {
  return qty === null ? null : qty * factor;
}

/** servings -> factor (target / base). 1 when either is unknown or invalid. */
export function scaleFactor(base: number | null | undefined, target: number | null | undefined): number {
  if (!base || !target || base <= 0 || target <= 0) return 1;
  return target / base;
}

/** Title-style capitalisation of the first letter only ("red onion" -> "Red onion"). */
export const sentenceCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// ---- grocery matching ---------------------------------------------------------------------------------------

const BASIC = /^(?:(?:freshly|fresh|ground|cracked|black|white|kosher|sea|table|flaky|fine|coarse|flake|himalayan)\s+)*(?:salt|pepper|peppercorns?)$/;
const WATER = /^(?:(?:cold|warm|hot|boiling|ice|ice-cold|lukewarm|tap|filtered|cool|room[- ]temperature)\s+)*water$/;

/**
 * Basics every kitchen has that never go on a shopping list: salt, pepper (any grind or colour), "salt and pepper",
 * plain water (cold, warm, boiling, ice). Takes an item name or a raw line ("Salt and pepper, to taste").
 */
export function isHiddenBasic(text: string): boolean {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim()
    .replace(/[,;(]?\s*(?:to taste|as needed|for (?:serving|garnish|seasoning|sprinkling)|optional|divided)\)?\s*$/, '')
    .replace(/^(?:(?:a|some|pinch of|dash of|a pinch of|a dash of)\s+)+/, '')
    .trim();
  if (!t) return false;
  return t.split(/\s*(?:,|&|\band\b|\bor\b|\/)\s*/).every((p) => BASIC.test(p) || WATER.test(p));
}

/** Words that describe a variety or form of an item without changing what it is: "old cheddar" is still cheddar. */
const MODIFIERS = new Set([
  'old', 'aged', 'sharp', 'mild', 'medium', 'extra', 'heavy', 'whipping', 'light', 'organic', 'shredded', 'grated', 'sliced', 'diced',
  'chopped', 'minced', 'cubed', 'crumbled', 'baby', 'large', 'small', 'mini', 'big', 'jumbo', 'plain', 'greek', 'whole', 'skim', 'skimmed',
  'unsalted', 'salted', 'boneless', 'skinless', 'lean', 'fresh', 'frozen', 'ripe', 'raw', 'dried', 'dry', 'canned', 'natural', 'unsweetened',
  'thick', 'thin', 'free-range', 'low-fat', 'full-fat', 'reduced-fat', 'non-fat', 'nonfat', 'fat-free', 'low-sodium', 'virgin', 'extra-virgin',
  'cooking', 'table', 'fine', 'coarse', 'roasted', 'toasted', 'smoked', 'seedless', 'firm', 'soft', 'pure', 'real', 'good', 'quality', 'new',
  'regular', 'instant', 'of', 'the', 'a', '1%', '2%', '3.25%', '35%', '18%',
]);

const matchTokens = (name: string) => canonicalItem(name).split(' ').filter(Boolean).map(singularWord);

/**
 * Whether a recipe ingredient and a list item are the same thing: equal names, or equal once harmless modifier words
 * are set aside. "cheddar" ~ "old cheddar", "cream" ~ "heavy cream", but never
 * "cream" ~ "sour cream", "pepper" ~ "bell pepper" or "milk" ~ "coconut milk".
 */
export function itemsMatch(a: string, b: string): boolean {
  const ta = matchTokens(a);
  const tb = matchTokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join(' ') === tb.join(' ')) return true;
  // same once the harmless modifiers are set aside ("shredded cheddar" ~ "old cheddar")
  const core = (t: string[]) => t.filter((w) => !MODIFIERS.has(w)).sort().join(' ');
  const ca = core(ta);
  return ca !== '' && ca === core(tb);
}
