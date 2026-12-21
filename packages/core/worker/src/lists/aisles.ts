import { eq, inArray } from 'drizzle-orm';
import type { AisleId } from '@fd/shared';
import { schema, type Db } from '../db/index.ts';
import type { Env } from '../env.ts';
import { CAPTION_MODEL, type AiLike } from '../providers/recipe-extractor.ts';

/**
 * Store aisles for shopping lists sorted "By aisle". An item's aisle is placed from its name: the household's own
 * correction (aisle_names, source 'user') beats what the AI said once (source 'ai'), which beats the built-in dictionary.
 * Aisles are app-only: never synced to Google Tasks, never written into notes. The web app holds the matching labels.
 */

export const AISLES: { id: AisleId; label: string; emoji: string }[] = [
  { id: 'produce', label: 'Produce', emoji: '🥬' },
  { id: 'bakery', label: 'Bakery', emoji: '🥖' },
  { id: 'meat', label: 'Meat & seafood', emoji: '🥩' },
  { id: 'deli', label: 'Deli', emoji: '🥪' },
  { id: 'dairy', label: 'Dairy & eggs', emoji: '🧀' },
  { id: 'frozen', label: 'Frozen', emoji: '🧊' },
  { id: 'pantry', label: 'Pantry', emoji: '🥫' },
  { id: 'snacks', label: 'Snacks', emoji: '🍿' },
  { id: 'drinks', label: 'Drinks', emoji: '🥤' },
  { id: 'household', label: 'Household', emoji: '🧻' },
  { id: 'personal', label: 'Personal care', emoji: '🧴' },
  { id: 'other', label: 'Other', emoji: '🛒' },
];

/** Every aisle id in the default walking order ('other' last). */
export const AISLE_IDS: AisleId[] = AISLES.map((a) => a.id);

export const isAisleId = (v: unknown): v is AisleId => typeof v === 'string' && (AISLE_IDS as string[]).includes(v);

/** True when `order` names every aisle exactly once with 'other' last. */
export const validAisleOrder = (order: readonly string[]): boolean =>
  order.length === AISLE_IDS.length && order[order.length - 1] === 'other' && AISLE_IDS.every((a) => order.includes(a));

// ---- names ------------------------------------------------------------------------------------------------------------

const UNITS = 'kgs?|g|grams?|lbs?|pounds?|oz|ounces?|ml|l|litres?|liters?|cups?|tbsp|tsp|packs?|packages?|bunch(?:es)?|cans?|tins?|bottles?|bags?|boxes|box|dozen|jars?|loaf|loaves|heads?|cloves?|pints?|qt|gal|gallons?|pcs?|pieces?|rolls?|sticks?|tubs?|cartons?';
const LEADING = new RegExp(`^(?:x\\s*)?\\d+(?:[.,/]\\d+)?(?:\\s*%\\s*|\\s*(?:x|${UNITS})\\b\\s*|\\s+)(?:of\\s+)?`, 'i');
const TRAILING_TIMES = /(?:^|\s)[x×]\s*\d+.*$/i;
const TRAILING_QTY = new RegExp(`\\s+\\d+(?:[.,/]\\d+)?\\s*(?:${UNITS})?\\s*$`, 'i');
const KEEP_S = /(?:ss|us|is)$/;

/** "berries" to "berry", "tomatoes" to "tomato", "avocados" to "avocado"; "glass", "hummus" and short words stay. */
export function singular(w: string): string {
  if (w.length <= 3 || KEEP_S.test(w) || !w.endsWith('s')) return w;
  if (/(?:ookies|oothies|rownies|eggies|oggies)$/.test(w)) return w.slice(0, -1);
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(?:ches|shes|xes|zes|oes)$/.test(w) && w.length > 4) return w.slice(0, -2);
  return w.slice(0, -1);
}

/**
 * The key an item name is remembered and looked up by: lowercase, without a leading or trailing quantity ("2", "x3",
 * "1 kg", "x6"), without parentheticals and punctuation, each word in its singular. "Avocados ×3" and "avocado" match.
 */
export function normalizeName(title: string): string {
  let s = title.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ').trim();
  s = s.replace(LEADING, '').replace(TRAILING_TIMES, '').replace(TRAILING_QTY, '');
  s = s.replace(/[^\p{L}\p{N}%\s'-]/gu, ' ').replace(/['’]/g, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return title.toLowerCase().replace(/\s+/g, ' ').trim();
  return s.split(' ').map(singular).join(' ');
}

// ---- dictionary -------------------------------------------------------------------------------------------------------

const WORDS: Record<Exclude<AisleId, 'other'>, string> = {
  produce: `apple, apricot, artichoke, arugula, asparagus, avocado, banana, basil, beet, beetroot, bell pepper, berry, blackberry, blueberry, bok choy, broccoli, broccolini,
    brussels sprout, butternut squash, cabbage, cantaloupe, carrot, cauliflower, celery, chard, cherry, chive, cilantro, clementine, coriander, corn on the cob, cucumber,
    dill, eggplant, endive, fennel, fig, garlic, ginger, grape, grapefruit, green bean, green onion, herb, honeydew, jalapeno, kale, kiwi, leek, lemon, lettuce, lime, mandarin,
    mango, melon, mint, mushroom, nectarine, onion, orange, oregano, papaya, parsley, parsnip, peach, pear, pepper, pineapple, plum, pomegranate, potato, pumpkin, radish,
    raspberry, rhubarb, romaine, rosemary, sage, salad, scallion, shallot, spinach, sprout, squash, strawberry, sweet potato, thyme, tomato, turnip, watermelon, yam, zucchini,
    courgette, spring mix, mesclun, corn, pea, lemongrass, snap pea, snow pea, sugar snap, plantain, persimmon, cranberry, fresh herb, microgreen, tangerine, lychee, date palm,
    bean sprout, jicama, kohlrabi, okra, tomatillo, rutabaga, daikon, watercress, baby carrot, cherry tomato, salad kit, coleslaw mix, avocados`,
  bakery: `bagel, baguette, bakery, bread, bun, brioche, ciabatta, cake, croissant, cupcake, danish, donut, doughnut, english muffin, focaccia, hamburger bun, hot dog bun, loaf,
    muffin, naan, pastry, pie, pita, pizza dough, pretzel, roll, scone, sourdough, tart, tortilla, wrap, flatbread, challah, rye, pie crust, birthday cake, cinnamon roll,
    sandwich bread, hawaiian roll, dinner roll, baked good, bread roll, crumpet, cookie dough`,
  meat: `bacon, beef, bratwurst, brisket, chicken, chicken breast, chicken thigh, chicken wing, chop, clam, cod, crab, drumstick, duck, fillet, fish, ground beef, ground turkey,
    ground pork, haddock, halibut, ham hock, lamb, lobster, meat, meatball, mince, mussel, oyster, pork, prawn, ribs, rib, roast, salmon, sausage, scallop, seafood, shrimp, sirloin,
    steak, tenderloin, thigh, tilapia, trout, tuna steak, turkey, veal, wing, breast, bone in, boneless, patty, burger patty, stew meat, short rib, pork belly, ground chicken,
    chicken sausage, italian sausage, breakfast sausage, venison, bison, sea bass, snapper, swordfish, mahi, whitefish, anchovy fresh, ground meat, flank, ribeye, strip loin, tofu fresh`,
  deli: `deli, deli meat, lunch meat, cold cut, prosciutto, salami, pepperoni, pastrami, bologna, mortadella, sliced turkey, sliced ham, sliced cheese, rotisserie chicken, rotisserie,
    olive bar, antipasto, charcuterie, hummus, tzatziki, guacamole, fresh pasta, fresh salsa, potato salad, pasta salad, deli salad, sandwich, sub, prepared meal, ready meal, cooked chicken,
    smoked salmon, lox, pate, mortadella, capicola, roast beef, chicken tender, dip, spread deli, tapenade, sushi, pickle deli, fresh dip, cold salad, soup fresh`,
  dairy: `butter, buttermilk, cheddar, cheese, cottage cheese, cream, cream cheese, creamer, egg, feta, goat cheese, gouda, half and half, half half, halloumi, heavy cream, kefir,
    margarine, mascarpone, milk, mozzarella, oat milk, almond milk, soy milk, parmesan, paneer, provolone, ricotta, sour cream, swiss, whipping cream, whipped cream, yogurt, yoghurt,
    brie, camembert, gruyere, colby, monterey jack, cheese slice, string cheese, shredded cheese, cheese curd, ghee, eggnog, chocolate milk, lactose free, dairy, egg white,
    blue cheese, asiago, havarti, pepper jack, queso, skyr, creme fraiche, cheese stick, babybel, laughing cow, cashew milk, coconut yogurt, plant milk, evaporated milk dairy`,
  frozen: `frozen, ice cream, gelato, sorbet, popsicle, ice pop, waffle, pizza, french fry, fries, hash brown, tater tot, fish stick, chicken nugget, nugget, perogy, pierogi, dumpling,
    potsticker, edamame frozen, frozen pea, ice cube, ice, freezer, tv dinner, frozen dinner, frozen meal, burrito, corn dog, pot pie, spring roll, egg roll, ice cream cone, frozen yogurt,
    cool whip, pie shell, puff pastry, phyllo, frozen fruit, frozen veg, frozen vegetable, frozen berry, popsicles, sherbet, ice cream sandwich, frozen waffle, frozen pizza, gyoza, tater`,
  pantry: `almond butter, baking powder, baking soda, barbecue sauce, bbq sauce, bean, black bean, bouillon, bran, breadcrumb, broth, brown sugar, canned tomato, can, cereal, chickpea,
    chili, chili flake, chocolate chip, cinnamon, cocoa, coconut milk, coffee, coffee bean, condiment, cooking spray, cornstarch, couscous, cracker, crushed tomato, cumin, curry,
    dressing, dried fruit, extract, flour, garlic powder, granola, gravy, honey, hot sauce, jam, jelly, ketchup, lemon juice, lentil, lime juice, maple syrup, mayo, mayonnaise, molasses,
    mustard, noodle, nutmeg, oat, oatmeal, oil, olive, olive oil, paprika, pasta, pasta sauce, peanut butter, pickle, pizza sauce, quinoa, relish, rice, rice vinegar, rigatoni, salsa, salt,
    sauce, sesame oil, soup, soy sauce, spaghetti, spice, stock, sugar, syrup, taco shell, taco seasoning, tahini, tea, tomato paste, tomato sauce, tuna, vanilla, vinegar, worcestershire,
    yeast, penne, macaroni, fusilli, linguine, lasagna, orzo, ramen, rolled oat, steel cut oat, pancake mix, baking mix, cake mix, apple sauce, applesauce, pumpkin puree, sriracha, miso,
    fish sauce, oyster sauce, hoisin, teriyaki, marinade, stuffing, polenta, grits, farro, barley, bulgur, chia, flax, hemp, protein powder, nutella, hazelnut spread, marshmallow, sprinkles,
    food coloring, icing, frosting, pie filling, canned corn, canned bean, refried bean, kidney bean, pinto bean, cannellini, navy bean, lima bean, split pea, dried bean, canned fish,
    sardine, anchovy, caper, sun dried tomato, artichoke heart, roasted pepper, pickled, kimchi, sauerkraut, pesto, alfredo, marinara, salad dressing, ranch, vinaigrette, tartar sauce,
    peanut, almond, walnut, pecan, cashew, pistachio, hazelnut, nut, seed, sunflower seed, pumpkin seed, raisin, date, prune, apricot dried, cranberry dried, instant coffee, espresso,
    matcha, green tea, black tea, herbal tea, tea bag, hot chocolate, cocoa mix, sweetener, stevia, agave, powdered sugar, icing sugar, bread flour, wheat flour, almond flour,
    coconut flour, cornmeal, semolina, rice noodle, vermicelli, udon, soba, wonton wrapper, rice paper, nori, seaweed, wasabi, curry paste, curry powder, garam masala, turmeric,
    cayenne, black pepper, peppercorn, bay leaf, onion powder, italian seasoning, chili powder, seasoning, rub, spice mix, taco kit, dinner kit, mac and cheese, boxed dinner,
    instant noodle, canned soup, canned tuna, canned salmon, canned chicken, canned tomato sauce, diced tomato, whole tomato, passata, coconut cream, evaporated milk,
    condensed milk, powdered milk, baby food, formula, cat food, dog food`,
  snacks: `chip, crisp, popcorn, pretzel snack, cracker snack, cookie, candy, chocolate, chocolate bar, gum, mint candy, granola bar, snack bar, protein bar, trail mix, jerky, fruit snack,
    gummy, licorice, tortilla chip, potato chip, cheese puff, rice cake, biscuit, wafer, brownie, fruit leather, pudding, jello, applesauce pouch, snack, treat, lollipop, caramel,
    marshmallow snack, fig bar, oreo, cheez it, goldfish, pringles, doritos, nut mix, dried mango, seaweed snack, pork rind, cheese cracker, graham cracker, animal cracker, nacho`,
  drinks: `beer, bottled water, champagne, cider, cola, cocktail, coconut water, energy drink, gatorade, ginger ale, ginger beer, gin, juice, kombucha, lemonade, liquor, mineral water, pop,
    prosecco, rum, seltzer, soda, sparkling water, sports drink, tonic, tonic water, vodka, water, whiskey, whisky, wine, red wine, white wine, rose wine, sake, tequila, brandy, liqueur,
    vermouth, bitters, mixer, root beer, orange juice, apple juice, cranberry juice, grape juice, pineapple juice, tomato juice, iced tea, cold brew, smoothie, protein shake, shake,
    lager, ale, ipa, stout, hard seltzer, cooler, soft drink, pepsi, coke, sprite, club soda, soda water, pellegrino, perrier, la croix, water bottle, case of water, flat water,
    nonalcoholic, non alcoholic, mocktail, cordial, squash drink, kool aid, crystal light, drink mix, juice box, capri sun`,
  household: `aluminum foil, aluminium foil, bin bag, bleach, birthday candle, candle, cat litter, cleaner, cleaning, cling wrap, dish soap, dish detergent, dishwasher, dishwasher pod,
    dryer sheet, fabric softener, foil, freezer bag, garbage bag, glass cleaner, glove, glue, hand towel, laundry, laundry detergent, light bulb, lightbulb, matches, napkin, paper plate,
    paper towel, parchment, parchment paper, plastic wrap, sandwich bag, ziploc, scrub, sponge, stain remover, tape, tissue, toilet paper, toilet cleaner, trash bag, wax paper, battery,
    broom, bulb, cleaning spray, disinfectant, wipe, disinfecting wipe, furnace filter, air freshener, lysol, mop, bucket, rubber band, scotch tape, scissors, pen, notebook, envelope,
    stamp, card, wrapping paper, gift bag, gift wrap, ribbon, balloon, party supply, plate, cup, plastic cup, plastic fork, plastic cutlery, straw, tinfoil, saran wrap, lint roller,
    oven cleaner, drain cleaner, plunger, fly trap, mouse trap, ant trap, pest, insect spray, bug spray, charcoal, lighter, lighter fluid, firewood, fire starter, tea light, dish rag,
    dishcloth, tea towel, kitchen towel, kitchen roll, paper napkin, zip bag, storage bag, food container, tupperware, container lid, coffee filter, filter, water filter, pet food`,
  personal: `antiperspirant, band aid, bandage, body wash, bubble bath, cologne, concealer, conditioner, cotton ball, cotton swab, q tip, razor, razor blade, shaving cream, shaving gel,
    contact lens, contact solution, cough drop, cough syrup, cream face, deodorant, diaper, diaper cream, dental floss, floss, face wash, face cream, feminine, first aid, hair gel,
    hair spray, hairspray, hand cream, hand lotion, hand sanitizer, hand soap, ibuprofen, lip balm, lipstick, lotion, makeup, makeup remover, mascara, medicine, moisturizer, mouthwash,
    nail polish, pad, perfume, tampon, pill, painkiller, acetaminophen, tylenol, advil, vitamin, supplement, probiotic, allergy, antacid, bug bite, sunscreen, sun screen, after sun,
    aloe, shampoo, soap, body lotion, toothbrush, toothpaste, tooth paste, wipes baby, baby wipe, baby shampoo, baby lotion, nursing pad, pacifier, sanitary, panty liner,
    toilet water, tweezer, nail clipper, nail file, hair tie, hair brush, comb, hair dye, hair color, body scrub, exfoliant, serum, toner, eye cream, sunblock, lip gloss, foundation,
    bath bomb, epsom salt, cold medicine, nasal spray, throat lozenge, eye drop, saline, thermometer, mask, face mask, bar soap, liquid soap, scented candle`,
};

/** Words that put an item in an aisle whatever else its name says ("frozen peas" is frozen, not produce). */
const MODIFIERS: Record<string, AisleId> = { frozen: 'frozen' };

/** Dictionary keys are normalised the same way names are, so "berries" and "berry" meet. Built once. */
const DICTIONARY: Map<string, AisleId> = (() => {
  const m = new Map<string, AisleId>();
  // later aisles win a duplicate key unless it is already set: the first listing (walking order) is the main reading
  for (const [aisle, words] of Object.entries(WORDS) as [AisleId, string][]) {
    for (const w of words.split(',')) {
      const k = normalizeName(w.replace(/\s+/g, ' ').trim());
      if (k && !m.has(k)) m.set(k, aisle);
    }
  }
  return m;
})();

/**
 * The aisle for a normalised name from the built-in dictionary, or null. A modifier word ("frozen") decides first; then the
 * whole name; then every run of words, longest first and from the right ("peanut butter" before "butter"; "dish soap"
 * before "soap"), then single words from the last ("chicken thighs" is meat, "baby spinach" is produce).
 */
export function dictionaryAisle(name: string): AisleId | null {
  const words = name.split(' ').filter(Boolean);
  if (!words.length) return null;
  for (const w of words) if (MODIFIERS[w]) return MODIFIERS[w]!;
  for (let len = Math.min(words.length, 3); len >= 1; len--) {
    for (let end = words.length; end - len >= 0; end--) {
      const hit = DICTIONARY.get(words.slice(end - len, end).join(' '));
      if (hit) return hit;
    }
  }
  return null;
}

// ---- lookup and placement -----------------------------------------------------------------------------------------------

type Overrides = Map<string, AisleId>;

/** The saved corrections (and cached AI answers) for some normalised names. The household's own beat the AI's. */
export async function loadOverrides(db: Db, names: string[]): Promise<Overrides> {
  const out: Overrides = new Map();
  const unique = [...new Set(names.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 80) {
    const rows = await db.select().from(schema.aisleNames).where(inArray(schema.aisleNames.name, unique.slice(i, i + 80))).all();
    for (const r of rows) if (isAisleId(r.aisle)) out.set(r.name, r.aisle);
  }
  return out;
}

/** The aisle from a loaded override map, else the dictionary. null when neither knows. */
export const aisleFrom = (overrides: Overrides, title: string): AisleId | null => {
  const name = normalizeName(title);
  return overrides.get(name) ?? dictionaryAisle(name);
};

/** Override (user or ai), else the dictionary, else null. No AI. */
export async function lookupAisle(db: Db, title: string): Promise<AisleId | null> {
  const name = normalizeName(title);
  const row = await db.select().from(schema.aisleNames).where(eq(schema.aisleNames.name, name)).get();
  if (row && isAisleId(row.aisle)) return row.aisle;
  return dictionaryAisle(name);
}

const AI_TIMEOUT_MS = 4000;
const AI_SYSTEM = `You file one grocery list item under a store aisle. Reply with JSON only: {"aisle": "<id>"} where id is exactly one of: ${AISLE_IDS.join(', ')}.
produce = fruit, vegetables, fresh herbs; bakery = bread, tortillas, cakes; meat = fresh meat and fish; deli = deli meats, prepared foods, dips; dairy = milk, cheese, eggs, butter, yogurt;
frozen = frozen food and ice cream; pantry = dry and canned goods, sauces, spices, oils, baking, coffee and tea; snacks = chips, candy, cookies, bars; drinks = water, juice, soda, beer, wine, kombucha;
household = cleaning, paper goods, bags, light bulbs, party and office supplies; personal = toiletries, medicine, cosmetics, baby care; other = anything that is not groceries or you cannot tell.`;

/** Asks Workers AI for one item's aisle. Returns null on any failure or an unusable answer; never throws. */
export async function classifyWithAi(ai: AiLike, title: string): Promise<AisleId | null> {
  try {
    const run = ai.run(CAPTION_MODEL, {
      messages: [{ role: 'system', content: AI_SYSTEM }, { role: 'user', content: `Item: ${title.slice(0, 120)}` }],
      response_format: { type: 'json_schema', json_schema: { type: 'object', properties: { aisle: { type: 'string', enum: AISLE_IDS } }, required: ['aisle'] } },
      max_tokens: 30,
    });
    const out = await Promise.race([run, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), AI_TIMEOUT_MS))]);
    const r = (out as { response?: unknown } | null)?.response;
    const v = r === undefined ? out : r;
    const obj = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
    const a = (obj as { aisle?: unknown } | null)?.aisle;
    return isAisleId(a) ? a : null;
  } catch {
    return null;
  }
}

/**
 * The aisle to store for a new or renamed item: lookup, then (when the dictionary does not know it and Workers AI is bound)
 * one small classification, cached by name as 'ai'. 'other' when nothing works. Never throws.
 */
export async function placeAisle(env: Pick<Env, 'AI'>, db: Db, title: string): Promise<AisleId> {
  try {
    const known = await lookupAisle(db, title);
    if (known) return known;
    if (!env.AI) return 'other';
    const name = normalizeName(title);
    const guess = await classifyWithAi(env.AI as unknown as AiLike, title);
    if (!guess) return 'other';
    if (name) {
      await db.insert(schema.aisleNames).values({ name, aisle: guess, source: 'ai', updated_at: Date.now() })
        .onConflictDoNothing().run();
    }
    return guess;
  } catch {
    return 'other';
  }
}

/** The household's correction: this name belongs in this aisle, on every shopping list. */
export async function saveOverride(db: Db, title: string, aisle: AisleId, now: number): Promise<void> {
  const name = normalizeName(title);
  if (!name) return;
  await db.insert(schema.aisleNames).values({ name, aisle, source: 'user', updated_at: now })
    .onConflictDoUpdate({ target: schema.aisleNames.name, set: { aisle, source: 'user', updated_at: now } }).run();
}
