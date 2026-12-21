import type { DraftData } from '@fd/shared';
import { parseIngredientLines } from './ingredient.ts';

/** Reader for schema.org Recipe JSON-LD (plan section 5, "Import"). The page is read with HTMLRewriter. */

type Json = unknown;
type Obj = Record<string, Json>;
const isObj = (v: Json): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', frac12: '½', frac14: '¼', frac34: '¾',
  deg: '°', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', times: '×',
};

export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => safeChar(Number(d)))
    .replace(/&([a-z0-9]+);/gi, (m, n: string) => NAMED_ENTITIES[n.toLowerCase()] ?? m);
}
const safeChar = (cp: number) => (cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : '');

/** Text of a JSON-LD string: tags removed, entities decoded, whitespace collapsed. */
export function plain(s: string): string {
  return decodeEntities(s.replace(/<\/?(?:p|li|div|br)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

/** ISO 8601 duration ("PT1H30M", "P0DT45M", "P1DT2H") -> minutes. Null when not a duration. */
export function parseDuration(v: Json): number | null {
  if (typeof v !== 'string') return null;
  const m = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(v.trim());
  if (!m || v.trim().length < 3) return null;
  const [, w, d, h, mi, s] = m.map((x) => (x === undefined ? 0 : Number(x))) as number[];
  const total = (w ?? 0) * 10080 + (d ?? 0) * 1440 + (h ?? 0) * 60 + (mi ?? 0) + Math.round((s ?? 0) / 60);
  return total > 0 ? Math.round(total) : null;
}

/** The text of every `<script type="application/ld+json">` in the page. */
export async function ldJsonBlocks(html: string): Promise<string[]> {
  const blocks: string[] = [];
  let cur = '';
  await new HTMLRewriter()
    .on('script[type="application/ld+json" i]', {
      element() {
        cur = '';
      },
      text(t) {
        cur += t.text;
        if (t.lastInTextNode) {
          blocks.push(cur);
          cur = '';
        }
      },
    })
    .transform(new Response(html))
    .text();
  return blocks;
}

function typesOf(n: Obj): string[] {
  const t = n['@type'];
  return (Array.isArray(t) ? t : [t]).filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^.*[/#]/, ''));
}

/** Walks arrays, @graph and nested objects; collects every node by @id and every Recipe node. */
function collect(root: Json, nodes: Map<string, Obj>, recipes: Obj[], depth = 0) {
  if (depth > 8) return;
  if (Array.isArray(root)) {
    for (const x of root) collect(x, nodes, recipes, depth + 1);
    return;
  }
  if (!isObj(root)) return;
  const id = root['@id'];
  if (typeof id === 'string' && Object.keys(root).length > 1) nodes.set(id, { ...nodes.get(id), ...root });
  if (typesOf(root).includes('Recipe')) recipes.push(root);
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'hasPart', 'itemListElement', 'item']) {
    if (root[key] !== undefined) collect(root[key], nodes, recipes, depth + 1);
  }
}

const resolve = (v: Json, nodes: Map<string, Obj>): Json => (isObj(v) && typeof v['@id'] === 'string' && Object.keys(v).length === 1 ? nodes.get(v['@id']) ?? v : v);

function strings(v: Json, nodes: Map<string, Obj>): string[] {
  const r = resolve(v, nodes);
  if (typeof r === 'string') return [r];
  if (typeof r === 'number') return [String(r)];
  if (Array.isArray(r)) return r.flatMap((x) => strings(x, nodes));
  return [];
}

/** First usable image URL: string, array, ImageObject ({url} or {contentUrl}), or an @id reference. */
function imageUrl(v: Json, nodes: Map<string, Obj>, base: string): string | null {
  const r = resolve(v, nodes);
  let raw: string | null = null;
  if (typeof r === 'string') raw = r;
  else if (Array.isArray(r)) {
    for (const x of r) {
      raw = imageUrl(x, nodes, base);
      if (raw) break;
    }
    return raw;
  } else if (isObj(r)) {
    const u = r['url'] ?? r['contentUrl'];
    raw = typeof u === 'string' ? u : null;
  }
  if (!raw) return null;
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function instructionSteps(v: Json, nodes: Map<string, Obj>): string[] {
  const r = resolve(v, nodes);
  if (typeof r === 'string') {
    const t = r.replace(/<\/(?:p|li|div)>|<br\s*\/?>/gi, '\n');
    return t.split(/\r?\n+/).map(plain).filter(Boolean);
  }
  if (Array.isArray(r)) return r.flatMap((x) => instructionSteps(x, nodes));
  if (isObj(r)) {
    const types = typesOf(r);
    if (types.includes('HowToSection') || types.includes('ItemList') || r['itemListElement'] !== undefined) {
      return instructionSteps(r['itemListElement'], nodes);
    }
    const text = r['text'] ?? r['name'] ?? r['description'];
    if (typeof text === 'string') return [plain(text)].filter(Boolean);
  }
  return [];
}

function servingsOf(v: Json, nodes: Map<string, Obj>): { servings: number | null; yield_text: string | null } {
  const all = strings(v, nodes).map((s) => s.trim()).filter(Boolean);
  if (!all.length) return { servings: null, yield_text: null };
  const pick = all.find((s) => /serv|people|portion|person/i.test(s)) ?? all[0]!;
  const n = /(\d+(?:\.\d+)?)/.exec(pick);
  const servings = n ? Math.max(1, Math.round(Number(n[1]))) : null;
  // "6", "6 servings", "4 people" are servings; "24 cookies" or "1 loaf" is what the recipe makes
  const isServings = /^\d+(?:\.\d+)?$/.test(pick) || /serv|people|portion|person/i.test(pick);
  return { servings, yield_text: isServings || !n ? null : plain(pick) };
}

const titleCase = (s: string) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());

function tagsOf(r: Obj, nodes: Map<string, Obj>): string[] {
  const raw = [r['recipeCategory'], r['recipeCuisine'], r['keywords']].flatMap((v) => strings(v, nodes));
  const out: string[] = [];
  for (const piece of raw.flatMap((s) => plain(s).split(/[,;|]/))) {
    const t = piece.trim();
    if (!t || t.length > 30 || t.split(' ').length > 3) continue;
    const tag = titleCase(t.toLowerCase());
    if (!out.some((o) => o.toLowerCase() === tag.toLowerCase())) out.push(tag);
    if (out.length >= 8) break;
  }
  return out;
}

export interface ExtractedRecipe {
  draft: DraftData;
  /** the photo to copy, absolute */
  image_url: string | null;
}

/** The first Recipe in a page's JSON-LD, mapped to a draft. Null when the page has none. */
export async function extractRecipe(html: string, pageUrl: string): Promise<ExtractedRecipe | null> {
  const nodes = new Map<string, Obj>();
  const recipes: Obj[] = [];
  for (const block of await ldJsonBlocks(html)) {
    let parsed: Json;
    try {
      parsed = JSON.parse(block.trim().replace(/^﻿/, ''));
    } catch {
      continue;
    }
    collect(parsed, nodes, recipes);
  }
  const r = recipes.find((x) => x['recipeIngredient'] !== undefined || x['ingredients'] !== undefined) ?? recipes[0];
  if (!r) return null;

  const title = typeof r['name'] === 'string' ? plain(r['name']) : '';
  const lines = strings(r['recipeIngredient'] ?? r['ingredients'], nodes).map(plain).filter(Boolean);
  const steps = instructionSteps(r['recipeInstructions'], nodes);
  if (!title || (!lines.length && !steps.length)) return null;

  const prep = parseDuration(r['prepTime']);
  let cook = parseDuration(r['cookTime']);
  const total = parseDuration(r['totalTime']);
  if (cook === null && total !== null) cook = Math.max(0, total - (prep ?? 0)) || null;
  const { servings, yield_text } = servingsOf(r['recipeYield'], nodes);

  let host: string | null = null;
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, '');
  } catch {
    host = null;
  }
  return {
    image_url: imageUrl(r['image'] ?? r['thumbnailUrl'], nodes, pageUrl),
    draft: {
      title,
      servings,
      yield_text,
      prep_minutes: prep,
      cook_minutes: cook,
      tags: tagsOf(r, nodes),
      ingredients: parseIngredientLines(lines),
      steps,
      source_url: pageUrl,
      source_site: host,
    },
  };
}
