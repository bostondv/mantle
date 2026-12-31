// Week helpers shared by the Meals screen and the Plan sheet. Days are 'YYYY-MM-DD' strings in the household zone.

import type { MealType } from '@fd/shared';

const noon = (day: string) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
};

export const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(noon(s).getTime());

export function addDays(day: string, n: number): string {
  const t = noon(day);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** Monday of the week containing `day`. */
export function weekStart(day: string): string {
  return addDays(day, -((noon(day).getUTCDay() + 6) % 7));
}

export const weekDays = (monday: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

/** The cache key of a week's meals; Meals.tsx and the sheets must agree so a save refreshes the page. */
export const weekKey = (monday: string) => `/api/meals?from=${monday}&to=${addDays(monday, 6)}`;

const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts });
const dayFmt = fmt({ day: 'numeric' });
const wdShort = fmt({ weekday: 'short' });
const wdLong = fmt({ weekday: 'long' });
const monDay = fmt({ month: 'short', day: 'numeric' });
const monOnly = fmt({ month: 'short' });

export const dayNum = (day: string) => dayFmt.format(noon(day));
export const weekdayShort = (day: string) => wdShort.format(noon(day));
export const weekdayLong = (day: string) => wdLong.format(noon(day));
export const monthDay = (day: string) => monDay.format(noon(day));

/** "Oct 12 – 18" or "Oct 26 – Nov 1" */
export function weekRange(monday: string): string {
  const sun = addDays(monday, 6);
  return monOnly.format(noon(monday)) === monOnly.format(noon(sun))
    ? `${monDay.format(noon(monday))} – ${dayNum(sun)}`
    : `${monDay.format(noon(monday))} – ${monDay.format(noon(sun))}`;
}

export const MEALS: MealType[] = ['breakfast', 'lunch', 'dinner', 'other'];

export const PASTELS = ['#FBF0D9', '#E1F3EA', '#FBE7E5', '#E4EEFB', '#F6E5DD', '#EDE9FC', '#FAE5EE'];
export const pastel = (key: string) => {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return PASTELS[h % PASTELS.length]!;
};

/** Leftovers and Eat out are stored as free text: "Leftovers", "Leftovers: Rigatoni alla vodka", "Eat out", "Eat out: Pizzeria". */
export const LEFTOVERS = 'Leftovers';
export const EAT_OUT = 'Eat out';
/** A planned dish's emoji: the recipe's, Leftovers / Eat out by their prefix, a note's (free text), else a fork. */
/** A food emoji for free text from common dish words (first match wins), so a typed meal doesn't look like a placeholder. */
const FOOD_EMOJI: [RegExp, string][] = [
  [/^leftovers\b/i, '🍱'], [/^eat out\b|takeout|take-out|restaurant/i, '🥡'],
  [/waffle/i, '🧇'], [/pancake|crepe/i, '🥞'], [/egg|omelet|frittata/i, '🍳'], [/oat|porridge|cereal|granola|yogurt|yoghurt/i, '🥣'],
  [/smoothie|shake/i, '🥤'], [/bagel/i, '🥯'], [/toast|bread|baguette/i, '🍞'], [/muffin|cake|cookie|scone/i, '🧁'],
  [/wrap|burrito/i, '🌯'], [/taco|fajita|quesadilla/i, '🌮'], [/sandwich|sub\b|panini/i, '🥪'], [/grilled cheese|cheese/i, '🧀'],
  [/salad|bowl/i, '🥗'], [/pasta|spaghetti|noodle|lasagn|mac\b/i, '🍝'], [/ramen|pho|udon/i, '🍜'], [/soup|chili|stew|curry/i, '🍲'],
  [/pizza/i, '🍕'], [/burger/i, '🍔'], [/hot ?dog/i, '🌭'], [/sushi/i, '🍣'], [/rice|stir.?fry/i, '🍚'], [/chicken|wings/i, '🍗'],
  [/fish|salmon|tuna|shrimp/i, '🐟'], [/steak|beef|bbq/i, '🥩'], [/fruit|apple|banana|berr/i, '🍎'],
];
export const freeEmoji = (e: { emoji: string | null; free_text: string | null }) =>
  e.emoji ?? (e.free_text ? (FOOD_EMOJI.find(([re]) => re.test(e.free_text!))?.[1] ?? '🍴') : '🍴');
export const minutesText = (m: number | null) => (m ? (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`) : '');

/** Where a dish is: the three keys of a meal entry. */
export interface MealSpot {
  date: string;
  meal: MealType;
  position: number;
}

/**
 * The plan after a drag, as the Worker will leave it (POST /api/meals/move): a move closes the gap behind and goes to
 * `to.position` (default last) in the target; a swap trades places with the dish at `to.position` (default 0).
 */
export function moveEntries<E extends MealSpot & { id: string }>(
  entries: E[],
  from: MealSpot,
  to: { date: string; meal: MealSpot['meal']; position?: number },
  mode: 'move' | 'swap',
): E[] {
  const at = (s: { date: string; meal: string }) => (e: E) => e.date === s.date && e.meal === s.meal;
  const sorted = (list: E[]) => [...list].sort((a, b) => a.position - b.position);
  const dragged = entries.find((e) => e.date === from.date && e.meal === from.meal && e.position === from.position);
  if (!dragged) return entries;
  const other = entries.find((e) => e.date === to.date && e.meal === to.meal && e.position === (to.position ?? 0));
  if (other?.id === dragged.id) return entries;
  if (mode === 'swap' && other) {
    return entries.map((e) =>
      e.id === dragged.id ? { ...e, date: to.date, meal: to.meal, position: other.position } : e.id === other.id ? { ...e, date: from.date, meal: from.meal, position: dragged.position } : e,
    );
  }
  if (from.date === to.date && from.meal === to.meal) return entries;
  const rest = entries.filter((e) => e.id !== dragged.id);
  const dense = new Map<string, number>();
  sorted(rest.filter(at(from))).forEach((e, i) => dense.set(e.id, i));
  const target = sorted(rest.filter(at(to)));
  const slot = Math.min(to.position ?? target.length, target.length);
  target.forEach((e, i) => dense.set(e.id, i < slot ? i : i + 1));
  return [
    ...rest.map((e) => (dense.has(e.id) ? { ...e, position: dense.get(e.id)! } : e)),
    { ...dragged, date: to.date, meal: to.meal, position: slot },
  ];
}

export const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', other: 'Other' } as const;
export const MEAL_OPTIONS = MEALS.map((value) => ({ value, label: MEAL_LABEL[value] }));
/** A slot after a day, mid-sentence: "Fri Oct 16 dinner", "Fri Oct 16 under Other". */
export const mealPhrase = (meal: MealType) => (meal === 'other' ? 'under Other' : MEAL_LABEL[meal].toLowerCase());
/** "Fri Oct 16" */
export const dayLabel = (day: string) => `${weekdayShort(day)} ${monthDay(day)}`;
/** The URL that selects a planned meal on the Meals screen (position 0 is left out). */
export const mealHref = (day: string, meal: string, pos = 0) => `/meals?day=${day}&meal=${meal}${pos ? `&pos=${pos}` : ''}`;
/** A recipe's page; `from` is where its back button returns to. */
export const recipeHref = (id: string, from: string) => `/recipes/${encodeURIComponent(id)}?from=${encodeURIComponent(from)}`;

/** What a dish without a photo shows: its emoji on a background that says what kind it is. */
export type MealArtKind = 'recipe' | 'leftovers' | 'eatout' | 'note';
export interface MealArt {
  kind: MealArtKind;
  emoji: string;
  /** a CSS `background` for the art box. Patterns are sized in em, so they scale with the emoji (a 30 px thumbnail and a 200 px hero both read). */
  background: string;
}

const WHITE = (a: number) => `rgba(247, 244, 236, ${a})`;
const CLEAR = 'rgba(247, 244, 236, 0)';
/** Backgrounds per kind. All colours are hex6 / rgba(): the frame's WebView drops #rrggbbaa. */
const ART: Record<Exclude<MealArtKind, 'recipe'>, string> = {
  // a tupperware lid: soft rings around the emoji on mint to teal
  leftovers: `repeating-radial-gradient(circle at 50% 50%, ${WHITE(0.3)} 0, ${WHITE(0.3)} .05em, ${CLEAR} .05em, ${CLEAR} .42em), linear-gradient(135deg, #E1F3EA, #E1F3EA)`,
  // an awning: diagonal stripes on coral to pink
  eatout: `repeating-linear-gradient(135deg, ${WHITE(0.3)} 0, ${WHITE(0.3)} .3em, ${CLEAR} .3em, ${CLEAR} .6em), linear-gradient(135deg, #FBF0D9, #FAE5EE)`,
  // a notebook page: ruled lines and a red margin on butter yellow
  note: `linear-gradient(90deg, ${CLEAR} 0, ${CLEAR} .8em, rgba(171, 73, 41, .5) .8em, rgba(171, 73, 41, .5) .84em, ${CLEAR} .84em), repeating-linear-gradient(180deg, ${CLEAR} 0, ${CLEAR} .38em, rgba(47, 99, 201, .26) .38em, rgba(47, 99, 201, .26) .41em), #FBF0D9`,
};

/** A recipe's art: its emoji (a fork and pan if it has none) on its own pastel, on a plate. */
export function recipeArt(id: string, emoji: string | null | undefined): MealArt {
  const plate = `radial-gradient(circle at 50% 50%, ${WHITE(0.6)} 0, ${WHITE(0.6)} .72em, ${WHITE(0.3)} .72em, ${WHITE(0.3)} .92em, ${CLEAR} .92em)`;
  return { kind: 'recipe', emoji: emoji || '🍳', background: `${plate}, ${pastel(id)}` };
}

/** The art of a planned dish with no photo: a recipe's plate, or Leftovers, Eat out and a note (a food emoji if its words match one). */
export function mealArt(e: { recipe_id?: string | null; emoji: string | null; free_text: string | null; title: string }): MealArt {
  if (e.recipe_id) return recipeArt(e.recipe_id, e.emoji);
  const text = e.free_text ?? e.title;
  const kind: MealArtKind = /^leftovers\b/i.test(text) ? 'leftovers' : /^eat out\b|takeout|take-out|restaurant/i.test(text) ? 'eatout' : 'note';
  const matched = FOOD_EMOJI.find(([re]) => re.test(text))?.[1];
  return { kind, emoji: e.emoji ?? (kind === 'note' ? (matched ?? '📝') : matched!), background: ART[kind as Exclude<MealArtKind, 'recipe'>] };
}
