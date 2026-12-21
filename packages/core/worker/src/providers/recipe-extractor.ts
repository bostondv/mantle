import type { DraftData, DraftIngredient } from '@fd/shared';
import { validateWithRetry } from '../meals/draft.ts';
import { groupName, normaliseUnit, parseIngredient } from '../meals/ingredient.ts';
import type { RecipeExtractor } from './types.ts';

/**
 * RECIPE_EXTRACTOR=workers-ai. Captions go to a text model in JSON mode, photos to a vision model. Output is
 * untrusted: validated with zod and retried once (meals/draft.ts), then ingredient lines the model ran together are
 * split (splitRunOnIngredient). Not wired in providers/index.ts yet (needs an `AI` binding in wrangler.jsonc and Env):
 * see the report. Untested against the real service.
 */

/** The part of the Workers AI binding we use. */
export interface AiLike {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
  /** Workers AI document conversion (PDF, ...) to markdown */
  toMarkdown?(files: { name: string; blob: Blob }[]): Promise<unknown>;
}

export const CAPTION_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const PHOTO_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
/** The longest text sent to the model. A spoken transcript is cut at its end; the recipe is usually early. */
export const MAX_INPUT_CHARS = 20_000;

const SYSTEM = `You turn recipe text into compact JSON. Reply with JSON only, no prose:
{"title": string, "servings": number|null, "prep_minutes": number|null, "cook_minutes": number|null, "tags": string[],
 "ingredients": [{"group": string|null, "items": string[]}], "steps": string[],
 "heads_up": [{"text": string, "kind": "marinate"|"soak"|"chill"|"rise"|"thaw"|"rest"|"make_ahead"|"other", "lead_minutes": number|null}]}
"ingredients": one entry per group of ingredients, in the order of the text; "items" are the ingredient lines as written, each with its amount ("1/2 cup olive oil"), not split into parts. Never invent ingredients or steps. "tags": up to 5 short words (cuisine, dish type, main ingredient).
"group" is the heading the lines sit under in the text, with or without a colon ("For the sauce:", "Marinade", "Salad"): keep every heading, short and in Title Case, no colon, no "For the" ("Sauce"). A heading is never an item. A recipe with no headings is one entry with "group" null, unless it clearly has separately made parts ("Chicken", "Sauce", "Salad"). Never reorder items.
"steps": the method, one string per step (a "Step 1" block, a numbered item or a paragraph), never one per sentence. Join the sentences of a step, keep its times, temperatures and amounts. Skip photos, tips, notes and nutrition.
"heads_up" is advance prep that must start well before cooking (about 30+ minutes of waiting, or overnight): marinating, brining, soaking, chilling or setting, rising, thawing, a long rest, components made the day before. Not ordinary cooking or a few minutes' rest. "text" is short and imperative ("Marinate for 24 hours"); "lead_minutes" is the wait in minutes (overnight 720, a day 1440) or null. Use [] when there is none.
Captions often run the ingredients together on one line: each ingredient is its own item ("3 cloves garlic"). Example: "2 pints tomato 1 shallot Salt" gives items "2 pints tomato", "1 shallot", "Salt".
The text may be a web page, a social caption, a video description or a spoken transcript. Only read a recipe that is actually in the text. If it has no ingredients and no method (a vlog, a sponsor message), reply with "ingredients": [] and "steps": [] and a short title saying what the text is about. Ignore greetings, sponsors, comments and asides.`;

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    servings: { type: ['number', 'null'] },
    prep_minutes: { type: ['number', 'null'] },
    cook_minutes: { type: ['number', 'null'] },
    tags: { type: 'array', items: { type: 'string' } },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: { group: { type: ['string', 'null'] }, items: { type: 'array', items: { type: 'string' } } },
        required: ['items'],
      },
    },
    steps: { type: 'array', items: { type: 'string' } },
    heads_up: {
      type: 'array',
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, kind: { type: 'string' }, lead_minutes: { type: ['number', 'null'] } },
        required: ['text'],
      },
    },
  },
  required: ['title', 'ingredients', 'steps'],
};

/**
 * The model's reply with its compact ingredient groups (`{ group, items: [line] }`) flattened into `{ raw, grp }` entries.
 * Entries that are already ingredient objects or plain strings are kept, so an older reply shape still validates.
 */
const reply = (out: unknown): unknown => {
  const r = (out as { response?: unknown } | null)?.response;
  const v = r === undefined ? out : r;
  if (!v || typeof v !== 'object' || !Array.isArray((v as { ingredients?: unknown }).ingredients)) return v;
  const flat: unknown[] = [];
  for (const e of (v as { ingredients: unknown[] }).ingredients) {
    if (typeof e === 'string') flat.push({ raw: e.trim() });
    else if (e && typeof e === 'object' && Array.isArray((e as { items?: unknown }).items)) {
      const g = (e as { group?: unknown }).group;
      for (const line of (e as { items: unknown[] }).items) {
        if (typeof line === 'string') flat.push({ raw: line.trim(), grp: typeof g === 'string' && g.trim() ? g : null });
      }
    } else flat.push(e);
  }
  return { ...(v as object), ingredients: flat.filter((i) => (i as { raw?: unknown } | null)?.raw !== '') };
};

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// ---- run-on ingredient lines ---------------------------------------------------------------------------------

/** A quantity token: starts with a digit or a vulgar fraction. */
const QTY_START = /^(?:\d|[¼½¾⅐-⅞])/;
const FRACTION_TOKEN = /^(?:\d+\/\d+|[¼½¾⅐-⅞])$/;
/** A word that ends the lead-in to a quantity ("plus 1 tbsp") so the quantity is not a new ingredient. */
const JOINING_WORDS = new Set(['plus', 'and', 'or', 'about', 'to', 'for', 'from', 'each', 'of']);
const CAPITALISED = /^[A-Z][a-z'’-]*$/;

/** Length (1 or 2 tokens, "1 1/2") of a quantity that starts a new ingredient at token i, or 0. */
function qtyLenAt(tokens: string[], i: number): number {
  const t = tokens[i];
  if (!t || !QTY_START.test(t)) return 0;
  const prev = (tokens[i - 1] ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (JOINING_WORDS.has(prev)) return 0;
  const mixed = /^\d+$/.test(t) && FRACTION_TOKEN.test(tokens[i + 1] ?? '');
  const len = mixed ? 2 : 1;
  // a quantity counts when a unit or a word follows it
  return /^[A-Za-z(]/.test(tokens[i + len] ?? '') ? len : 0;
}

/** Puts the carried name in front of a quantity line, after its unit: "8 oz block" + "Feta" -> "8 oz feta, block". */
function withName(name: string, body: string[], len: number): string {
  const unitAt = body[len] !== undefined && normaliseUnit(body[len]) ? len + 1 : len;
  const head = body.slice(0, unitAt).join(' ');
  const rest = body.slice(unitAt);
  return `${head} ${name.toLowerCase()}${rest.length ? `, ${rest.join(' ')}` : ''}`;
}

/**
 * One ingredient whose raw holds two or more quantities ("2 pints tomato 1 shallot 3 cloves garlic ..."): split before each
 * quantity, and give each piece its own parse. Capitalised words after a quantity line with no amount ("Salt Thyme") are
 * separate entries with qty null (flag "missing"), except the last one, which names the next quantity line ("Feta 8 oz
 * block"). Deterministic, no model. A raw with one quantity is returned unchanged.
 */
export function splitRunOnIngredient(ing: DraftIngredient): DraftIngredient[] {
  const tokens = ing.raw.split(/\s+/).filter(Boolean);
  const starts: { at: number; len: number }[] = [];
  for (let i = 0; i < tokens.length; ) {
    const len = qtyLenAt(tokens, i);
    if (len) {
      starts.push({ at: i, len });
      i += len;
    } else i++;
  }
  if (starts.length < 2) return [ing];

  const starred = new Map<number, number>(starts.map((s) => [s.at, s.len] as const));
  const cuts = [0, ...starts.map((s) => s.at).filter((a) => a > 0), tokens.length];
  const pieces = cuts.slice(0, -1).map((from, k) => ({ from, to: cuts[k + 1]!, len: starred.get(from) ?? 0 }));

  const out: DraftIngredient[] = [];
  const parsed = (text: string, raw: string): DraftIngredient => {
    const { heading: _h, ...p } = parseIngredient(text);
    return { ...p, raw, grp: ing.grp };
  };
  let carry: string | null = null;
  pieces.forEach((p, i) => {
    const incoming = carry;
    carry = null;
    let body = tokens.slice(p.from, p.to);
    let run: string[] = [];
    if (p.len) {
      // capitalised words at the end of the line, after the quantity and at least one word
      let j = body.length;
      while (j > p.len + 1 && CAPITALISED.test(body[j - 1]!)) j--;
      run = body.slice(j);
      body = body.slice(0, j);
      if (pieces[i + 1]?.len) {
        carry = run.length ? run[run.length - 1]! : null;
        run = run.slice(0, -1);
      }
    }
    if (!p.len) {
      // text before the first quantity is left as one entry
      out.push(parsed(body.join(' '), body.join(' ')));
      return;
    }
    const raw = incoming ? [incoming, ...body].join(' ') : body.join(' ');
    out.push(parsed(incoming ? withName(incoming, body, p.len) : raw, raw));
    for (const w of run) out.push(parsed(w, w));
  });
  return out;
}

/**
 * Our parser is more reliable than the model at qty/unit/item, so each extracted line is re-parsed from its `raw`.
 * Our reading wins when it finds an item and loses no amount; the given fields stay otherwise, and "guessed" is kept.
 */
export function reparseIngredient(ing: DraftIngredient): DraftIngredient {
  const { heading: _h, ...p } = parseIngredient(ing.raw);
  // keep a reading that already has an amount ours can't see (e.g. the splitter's "Feta 8 oz block" -> 8 oz feta)
  if (!p.item || (p.qty == null && ing.qty != null)) return ing;
  const out: DraftIngredient = { ...p, raw: ing.raw, grp: ing.grp ?? null, note: p.note ?? ing.note ?? null };
  if (ing.flag === 'guessed' && p.qty != null) out.flag = 'guessed';
  return out;
}

/**
 * Heading lines the model left among the ingredients ("For the sauce:") become the group of the lines after them and are
 * dropped; every group name is tidied (groupName). A line keeps the group the model gave it, else the last heading's.
 */
export function applyHeadings(list: DraftIngredient[]): DraftIngredient[] {
  const out: DraftIngredient[] = [];
  let current: string | null = null;
  for (const ing of list) {
    const p = parseIngredient(ing.raw);
    if (p.heading !== undefined) {
      current = groupName(p.heading);
      continue;
    }
    out.push({ ...ing, grp: groupName(ing.grp ?? '') ?? current });
  }
  return out;
}

/** The extractor's ingredient lines, with run-on lines split and every line re-parsed by our parser. */
const splitDraft = (d: DraftData): DraftData => ({
  ...d,
  ingredients: applyHeadings(d.ingredients.flatMap(splitRunOnIngredient).map(reparseIngredient)),
});

export class WorkersAiExtractor implements RecipeExtractor {
  constructor(private ai: AiLike) {}

  fromCaption(text: string, sourceUrl?: string): Promise<DraftData> {
    return validateWithRetry(async () =>
      reply(
        await this.ai.run(CAPTION_MODEL, {
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `Text:\n${text.slice(0, MAX_INPUT_CHARS)}` },
          ],
          response_format: { type: 'json_schema', json_schema: SCHEMA },
          max_tokens: 2500,
        }),
      ),
    ).then((d) => splitDraft(sourceUrl ? { ...d, source_url: sourceUrl } : d));
  }

  async documentText(bytes: ArrayBuffer, mime: string, name: string): Promise<string> {
    if (!this.ai.toMarkdown) throw new Error('toMarkdown unavailable');
    const out = (await this.ai.toMarkdown([{ name, blob: new Blob([bytes], { type: mime }) }])) as { data?: unknown; error?: unknown }[];
    const first = Array.isArray(out) ? out[0] : undefined;
    if (!first || first.error) throw new Error('document conversion failed');
    return typeof first.data === 'string' ? first.data : '';
  }

  fromPhoto(bytes: ArrayBuffer, mime: string): Promise<DraftData> {
    const url = `data:${mime};base64,${toBase64(new Uint8Array(bytes))}`;
    return validateWithRetry(async () =>
      reply(
        await this.ai.run(PHOTO_MODEL, {
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: [{ type: 'text', text: 'Read the recipe in this image.' }, { type: 'image_url', image_url: { url } }] },
          ],
          max_tokens: 2500,
        }),
      ),
    ).then(splitDraft);
  }
}
