import type { DraftData } from '@fd/shared';
import { parseIngredientLines } from './ingredient.ts';
import { decodeEntities, plain, type ExtractedRecipe } from './jsonld.ts';
import { metaTags } from './social.ts';

/**
 * Reading a recipe page that has no schema.org Recipe JSON-LD (plan section 5, "Import"):
 *  - WP Recipe Maker print pages (/wprm_print/<slug>): `.wprm-recipe` markup, and the post URL they came from.
 *  - schema.org microdata (itemprop="recipeIngredient" ...).
 *  - cleanPageText(): the page's readable text, for the extractor when nothing structured is there.
 */

const attr = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find((x) => x !== undefined);
const abs = (raw: string | undefined, base: string): string | null => {
  if (!raw) return null;
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};

// ---- WP Recipe Maker -------------------------------------------------------------------------------------------

/** True for a WPRM print URL (https://site/wprm_print/<slug> or ?wprm_print=). */
export const isWprmPrint = (url: string): boolean => /\/wprm_print\b/.test(url);

/**
 * The post a WPRM print page was printed from: the `wprm_print_url` script variable, else the "Go Back" button's link
 * without its query string. Null when neither is there. The post page carries the recipe's JSON-LD.
 */
export function wprmPostUrl(html: string, printUrl: string): string | null {
  const v = /wprm_print_url\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(html)?.[1];
  let raw: string | null = null;
  if (v) {
    try {
      raw = JSON.parse(`"${v}"`) as string;
    } catch {
      raw = v.replace(/\\\//g, '/');
    }
  } else {
    const back = /<a\b[^>]*id=["']wprm-print-button-back["'][^>]*>/i.exec(html)?.[0];
    raw = back ? (attr(back, 'href') ?? null) : null;
  }
  const u = abs(raw ?? undefined, printUrl);
  if (!u) return null;
  const clean = new URL(u);
  clean.search = '';
  clean.hash = '';
  return clean.toString() === printUrl ? null : clean.toString();
}

const innerOf = (html: string, re: RegExp) => re.exec(html)?.[1];
const clean = (s: string) =>
  plain(s.replace(/<(?:script|style|svg)\b[\s\S]*?<\/(?:script|style|svg)>/gi, ' ').replace(/<img\b[^>]*>/gi, ' '));

/** Minutes of a WPRM time block (`wprm-recipe-prep_time-days|hours|minutes`). */
function wprmMinutes(html: string, kind: 'prep_time' | 'cook_time'): number | null {
  const n = (unit: string) => Number(innerOf(html, new RegExp(`wprm-recipe-${kind}-${unit}"[^>]*>\\s*(\\d+(?:\\.\\d+)?)`)) ?? 0);
  const total = n('days') * 1440 + n('hours') * 60 + n('minutes');
  return total > 0 ? Math.round(total) : null;
}

/** A WP Recipe Maker recipe (print page or post page) read from its markup. Null when there is no usable recipe. */
export function wprmRecipe(html: string, pageUrl: string): ExtractedRecipe | null {
  if (!html.includes('wprm-recipe')) return null;
  const title = clean(innerOf(html, /<h\d[^>]*class="[^"]*\bwprm-recipe-name\b[^"]*"[^>]*>([\s\S]*?)<\/h\d>/i) ?? '');

  // ingredients, group by group; the group name becomes `grp`
  const lines: string[] = [];
  const groups = html.split(/<div[^>]*class="[^"]*\bwprm-recipe-ingredient-group\b[^"]*"[^>]*>/i).slice(1);
  const ingredientBlocks = groups.length ? groups : [html];
  for (const g of ingredientBlocks) {
    const name = clean(innerOf(g, /<h\d[^>]*class="[^"]*\bwprm-recipe-ingredient-group-name\b[^"]*"[^>]*>([\s\S]*?)<\/h\d>/i) ?? '');
    const items = [...g.matchAll(/<li[^>]*class="[^"]*\bwprm-recipe-ingredient\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => clean(m[1]!)).filter(Boolean);
    if (!items.length) continue;
    if (name) lines.push(`${name}:`);
    lines.push(...items);
  }

  const steps = [...html.matchAll(/<div[^>]*class="[^"]*\bwprm-recipe-instruction-text\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi)].map((m) => clean(m[1]!)).filter(Boolean);
  if (!title || (!lines.length && !steps.length)) return null;

  const servings = Number(innerOf(html, /class="[^"]*\bwprm-recipe-servings\b[^"]*"[^>]*>\s*(\d+)/i) ?? 0) || null;
  const tags = ['course', 'cuisine']
    .flatMap((k) => (innerOf(html, new RegExp(`class="[^"]*\\bwprm-recipe-${k}\\b[^"]*"[^>]*>([\\s\\S]*?)</span>`, 'i')) ?? '').split(','))
    .map((t) => clean(t))
    .filter((t) => t && t.length <= 30);
  const imgTag = /<div[^>]*class="[^"]*\bwprm-recipe-image\b[^"]*"[^>]*>[\s\S]*?(<img\b[^>]*>)/i.exec(html)?.[1];
  const image = imgTag ? abs(attr(imgTag, 'data-lazy-src') ?? attr(imgTag, 'src'), pageUrl) : null;

  let host: string | null = null;
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {
    host = null;
  }
  const draft: DraftData = {
    title,
    servings,
    prep_minutes: wprmMinutes(html, 'prep_time'),
    cook_minutes: wprmMinutes(html, 'cook_time'),
    tags: [...new Set(tags)].slice(0, 8),
    ingredients: parseIngredientLines(lines),
    steps,
    source_url: pageUrl,
    source_site: host,
  };
  return { draft, image_url: image };
}

// ---- microdata -------------------------------------------------------------------------------------------------

/** schema.org Recipe microdata (itemtype .../Recipe with itemprop recipeIngredient / recipeInstructions). */
export function microdataRecipe(html: string, pageUrl: string): ExtractedRecipe | null {
  if (!/itemtype\s*=\s*["']?https?:\/\/schema\.org\/Recipe/i.test(html)) return null;
  const prop = (name: string) =>
    [...html.matchAll(new RegExp(`<(\\w+)\\b[^>]*itemprop=["']?(?:${name})["']?[^>]*>([\\s\\S]*?)</\\1>`, 'gi'))].map((m) => clean(m[2]!)).filter(Boolean);
  const metaContent = (name: string) => {
    const tag = new RegExp(`<meta\\b[^>]*itemprop=["']?${name}["']?[^>]*>`, 'i').exec(html)?.[0];
    return tag ? attr(tag, 'content') : undefined;
  };
  const title = prop('name')[0] ?? '';
  const lines = prop('recipeIngredient|ingredients');
  // instructions may be one block or one element per step
  let steps = prop('recipeInstructions').flatMap((s) => (s.length > 600 ? s.split(/(?<=[.!?])\s+(?=[A-Z])/) : [s]));
  steps = steps.filter(Boolean);
  if (!title || (!lines.length && !steps.length)) return null;
  const img = /<img\b[^>]*itemprop=["']?image["']?[^>]*>/i.exec(html)?.[0];
  const imageRaw = img ? attr(img, 'src') : metaContent('image');
  let host: string | null = null;
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {
    host = null;
  }
  const yieldN = Number(/\d+/.exec(prop('recipeYield')[0] ?? '')?.[0] ?? 0) || null;
  return {
    image_url: abs(imageRaw, pageUrl),
    draft: {
      title, servings: yieldN, prep_minutes: null, cook_minutes: null, tags: [],
      ingredients: parseIngredientLines(lines), steps, source_url: pageUrl, source_site: host,
    },
  };
}

// ---- readable text ---------------------------------------------------------------------------------------------

/** The longest page text sent to the extractor. */
export const PAGE_TEXT_MAX = 15_000;

export interface PageText {
  title: string | null;
  description: string | null;
  image_url: string | null;
  /** title, description and the readable body, ready for RecipeExtractor.fromCaption */
  text: string;
}

const DROP_ELEMENTS = ['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'select', 'dialog'];

/**
 * The readable text of a page: scripts, styles, navigation, header, footer and forms removed, `<main>` or `<article>`
 * preferred when it holds enough, block tags turned into line breaks, entities decoded, capped at PAGE_TEXT_MAX.
 * Prefixed with the page title and og/meta description, which on social and video pages is often the whole recipe.
 */
export async function cleanPageText(html: string, pageUrl: string): Promise<PageText> {
  const meta = await metaTags(html);
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim() || meta.get('og:title') || null;
  const description = meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description') ?? null;
  const image = abs(meta.get('og:image') ?? meta.get('twitter:image'), pageUrl);

  let body = html.replace(/<!--[\s\S]*?-->/g, ' ');
  body = /<body[^>]*>([\s\S]*)/i.exec(body)?.[1] ?? body;
  for (const tag of DROP_ELEMENTS) body = body.replace(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, 'gi'), ' ');
  const main = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(body)?.[2];
  if (main && main.length > 800) body = main;
  const text = decodeEntities(
    body
      .replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6]|tr|section|table|dt|dd)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

  const head = [title && `Title: ${title}`, description && `Description: ${description}`].filter(Boolean).join('\n');
  return { title, description, image_url: image, text: `${head}\n\n${text}`.trim().slice(0, PAGE_TEXT_MAX) };
}
