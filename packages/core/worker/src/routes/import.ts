import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { DraftData } from '@fd/shared';
import type { AppEnv } from '../env.ts';
import type { PageFetcher } from '../providers/types.ts';
import { clampDraft, draftDataSchema, normaliseDraft, validateWithRetry } from '../meals/draft.ts';
import { insertDraft } from '../meals/draftstore.ts';
import { extractRecipe, type ExtractedRecipe } from '../meals/jsonld.ts';
import { cleanPageText, isWprmPrint, microdataRecipe, wprmPostUrl, wprmRecipe } from '../meals/pagetext.ts';
import type { FetchedPage } from '../providers/types.ts';
import { copyImageToR2, MAX_PHOTO_BYTES, sniffImage } from '../meals/photo.ts';
import { creatorOf, newId } from '../meals/store.ts';
import {
  CAPTION_MIN,
  captionLinks,
  peekSocial,
  previewMeta,
  socialSite,
  TRANSCRIPT_HINT,
  youtubeId,
  youtubeTranscript,
  type SocialPeek,
  type SocialSite,
} from '../meals/social.ts';
import { canFetchImage, FetchRefused, FetchTimeout } from '../providers/fetch-page.ts';
import { takeShare } from '../meals/share.ts';
import { PlanRefused, releaseRoom, requireRoom, reserveRoom } from '../entitlements/guard.ts';
import { hourlyCap } from '../lib/ratelimit.ts';

/**
 * Recipe import (plan section 5). Every import returns a Draft (201) with `strategy` (how it was read) and `recipe_page`
 * (the recipe page a social post linked to, else null), both for debugging; nothing is saved until it is reviewed.
 *  - POST /api/import/url { url, text? }: PageFetcher, Recipe JSON-LD (incl. @graph), photo copied to R2.
 *      Instagram, TikTok and YouTube links (meals/social.ts) are read for a caption instead, and `text` (a pasted
 *      caption of at least 40 characters) is used as the caption when given. A recipe link in that caption is imported
 *      from its JSON-LD first (up to 2 links; social and link-in-bio sites are skipped): the draft keeps the social link
 *      as source_url and names the recipe page in notes. Otherwise the caption is extracted; a YouTube caption with fewer
 *      than 2 ingredients is compared with the video's spoken transcript. A social post whose extraction gives fewer than
 *      2 ingredients and no steps is not saved: 422 caption_needed { source_url, source_site } (also when no caption can be read).
 *      A YouTube caption with too few amounts (weakAmounts) is compared with the video's spoken transcript: the draft with
 *      more ingredients that have an amount is kept, a tie keeps the caption. `strategy` records each step.
 *      errors: 400 url_not_allowed, 422 fetch_failed (page unreachable or not 2xx), 422 no_recipe_found
 *  - POST /api/import { input }: one entry. A link in the input goes to /url (the rest is the pasted caption), any other text to /caption.
 *      /url on an ordinary page reads, in order: JSON-LD, a WPRM print page's post (JSON-LD), WPRM markup, microdata, then the
 *      page's cleaned text through the RecipeExtractor (strategy `ai-text`). 422 no_recipe_found when none gives a recipe.
 *  - POST /api/import/caption { text, source_url?, source_site? }: RecipeExtractor, output validated with zod (one retry); 502 extraction_failed
 *  - POST /api/import/photo (multipart, field `file`, jpeg/png/webp/gif up to 10 MB): RecipeExtractor vision; 415 unsupported_image
 *
 * Every failure answers `{ error, reason, ... }`: `error` is the code the client maps to a message (unchanged), and `reason`
 * is a short machine word such as `fetch_status_404` or `text_too_short(12)`: never a URL, text, token or body. The same
 * reason is logged once as `import fail <host> stage=<stage> reason=<reason>` (host only; `none` when there is no link).
 */
export const importRoutes = new Hono<AppEnv>();

/** Imports a minute per household, as production has it (hourlyCap scales it up in ENV=local). */
export const IMPORT_PER_HOUSEHOLD_MIN = 15;

importRoutes.use('*', async (c, next) => {
  if (!(await c.var.lobby.hit(`import:household:${c.var.householdId}`, hourlyCap(c.env, IMPORT_PER_HOUSEHOLD_MIN), 60_000, Date.now()))) {
    return c.json({ error: 'rate_limited' }, 429);
  }
  await next();
});

/**
 * Copies a recipe image to R2 and meters it against the household's `photo_bytes` cap immediately.
 * If the quota is full, deletes the copied object and returns null (a missing photo never fails an import).
 */
async function copyMeteredPhoto(c: Context<AppEnv>, url: string | null | undefined, id: string): Promise<{ key: string | null; bytes: number }> {
  const fetcher = c.var.providers.fetcher;
  const key = await copyImageToR2(c.env.PHOTOS, url, canFetchImage(fetcher) ? (u) => fetcher.fetchImage(u) : null, id);
  if (!key) return { key: null, bytes: 0 };
  const head = await c.env.PHOTOS.head(key);
  const bytes = head?.size ?? 0;
  if (bytes > 0) {
    try {
      await reserveRoom(c, 'photo_bytes', bytes);
    } catch (err) {
      await c.env.PHOTOS.delete(key);
      if (err instanceof PlanRefused) return { key: null, bytes: 0 };
      throw err;
    }
  }
  return { key, bytes };
}

async function dropMeteredPhoto(c: Context<AppEnv>, photo: { key: string | null; bytes: number }): Promise<void> {
  if (!photo.key) return;
  await c.env.PHOTOS.delete(photo.key);
  if (photo.bytes > 0) await releaseRoom(c, 'photo_bytes', photo.bytes);
}

/** Time allowed per external step, and for a whole import request (the client gives up at 90 s; a step can run to 60 s). */
export const AI_MS = 60_000;
export const DOC_MS = 30_000;
export const TOTAL_MS = 85_000;

class StepTimeout extends Error {
  constructor() {
    super('timeout');
  }
}
/** Rejects with StepTimeout when `p` takes longer than `ms`. (A Workers AI call can't be aborted; it is left behind.) */
function timed<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => (t = setTimeout(() => no(new StepTimeout()), ms)))]).finally(() => clearTimeout(t));
}
const isTimeout = (e: unknown) => e instanceof StepTimeout || e instanceof FetchTimeout;

/** The class name of a thrown value, for a reason. */
const errName = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** The first issue of a zod error as `path:code` (`root:code` at the top), else the error's name. */
function issueOf(e: unknown): string {
  if (e instanceof z.ZodError) {
    const first = e.issues[0];
    if (first) return `${first.path.map(String).join('.') || 'root'}:${first.code}`;
  }
  return errName(e);
}

/** Why the finished draft was refused: the first schema issue. */
const finishReason = (e: unknown) => `finish_invalid:${issueOf(e)}`;

/**
 * Why the model call failed: a timeout, a draft that did not match the schema (its first zod issue is reported), or
 * the error's name and message (trimmed to 120 characters).
 */
function aiReason(e: unknown): string {
  if (isTimeout(e)) return 'timeout';
  if (e instanceof z.ZodError) return `ai_invalid:${issueOf(e)}`;
  const msg = e instanceof Error ? e.message : '';
  const short = msg.replace(/\s+/g, ' ').slice(0, 120);
  return `ai_threw:${errName(e)}${short ? `:${short}` : ''}`;
}

/** Why a model draft is not worth saving: no usable ingredients (two, or some steps), and/or no title. */
function unusableWhy(d: DraftData | null, text: string): string {
  if (!d) return `text_too_short(${text.length})`;
  const missing = [d.title.trim() ? '' : 'no_title', d.ingredients.length < 2 && d.steps.length === 0 ? 'no_ingredients' : ''].filter(Boolean);
  return `ai_not_usable:${missing.join('+') || 'thin'}`;
}

/** The host of a link without `www.`, for the log: never the path or query. */
function hostOf(url: string | null | undefined): string {
  if (!url) return 'none';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'invalid';
  }
}

/** A failed import: one log line (host, stage, reason) and the answer, which keeps the error code and status and adds the reason. */
function fail(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  error: string,
  url: string | null | undefined,
  stage: string,
  reason: string,
  extra: Record<string, unknown> = {},
) {
  console.warn(`import fail ${hostOf(url)} stage=${stage} reason=${reason}`);
  return c.json({ error, reason, ...extra }, status);
}

/** A handler under the request budget: past TOTAL_MS the answer is 504 { error: 'timeout' }, and a throw is a typed JSON error, never a hang. */
async function budget(c: Context<AppEnv>, run: () => Promise<Response>): Promise<Response> {
  try {
    return await timed(run(), TOTAL_MS);
  } catch (e) {
    if (e instanceof PlanRefused) throw e; // the plan's 402, answered by the app (household/app.ts)
    if (isTimeout(e)) return fail(c, 504, 'timeout', null, 'budget', 'timeout');
    return fail(c, 500, 'import_failed', null, 'budget', `threw:${errName(e)}`);
  }
}

/** Query parameters that only track where a link was shared from. */
const TRACKING_PARAM = /^(?:utm_.*|fbclid|gclid|igsh|igshid|dlrf|mc_cid|mc_eid)$/i;
/** The link without tracking parameters. */
export function stripTracking(raw: string): string {
  try {
    const u = new URL(raw);
    for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return raw;
  }
}

/** A page that is a login wall: a short page titled or headed Log in / Sign in. */
export function looksLikeLoginWall(html: string): boolean {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const text = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  return /\b(log ?in|sign ?in)\b/i.test(title) && text.length < 4000 && !/ingredient/i.test(text);
}

/** Recipe pages linked from a social caption that are tried, in order. */
const LINKS_TRIED = 2;

/** Clamp to the schema's limits, validate, tidy. Throws when the result is unusable. */
const finish = (d: DraftData): DraftData => normaliseDraft(draftDataSchema.parse(clampDraft(d)));

/** A draft, or the stage that failed and a short reason why there is none. */
type Made = { data: DraftData } | { data: null; stage: string; reason: string };

type Fetched = FetchedPage | { refused: string } | { timeout: true } | { threw: string };

type PageRead =
  | { kind: 'ok'; url: string; found: ExtractedRecipe; how: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'fetch_failed'; status?: number; reason: string }
  | { kind: 'timeout' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'no_recipe'; page: FetchedPage };

/** A page fetched without throwing: refusals, timeouts and failures are values. */
async function tryFetch(fetcher: PageFetcher, url: string): Promise<Fetched> {
  try {
    return await fetcher.fetch(url);
  } catch (e) {
    if (e instanceof FetchRefused) return { refused: e.message };
    if (e instanceof FetchTimeout) return { timeout: true };
    return { threw: errName(e) };
  }
}

/**
 * Reads a recipe page without a model, in order: schema.org JSON-LD; for a WP Recipe Maker print page (/wprm_print/...)
 * the post it was printed from (its JSON-LD); WPRM markup; schema.org microdata. `how` names the one that worked.
 * A refused or unreachable page is reported, not thrown. A page with none of these is returned as `no_recipe` with the
 * page, so the caller can send its text to the extractor.
 */
async function readRecipePage(fetcher: PageFetcher, url: string): Promise<PageRead> {
  const page = await tryFetch(fetcher, url);
  if ('refused' in page) return { kind: 'refused', reason: page.refused };
  if ('timeout' in page) return { kind: 'timeout' };
  if ('threw' in page) return { kind: 'fetch_failed', reason: `fetch_threw:${page.threw}` };
  if (page.status === 401 || page.status === 403 || page.status === 429) return { kind: 'blocked', reason: `blocked_status_${page.status}` };
  if (page.status < 200 || page.status >= 300) return { kind: 'fetch_failed', status: page.status, reason: `fetch_status_${page.status}` };

  const ld = await extractRecipe(page.html, page.url);
  if (ld) return { kind: 'ok', url: page.url, found: ld, how: 'jsonld' };

  if (isWprmPrint(page.url)) {
    const post = wprmPostUrl(page.html, page.url);
    const fallback = post ? null : new URL(page.url).pathname.match(/\/wprm_print\/([^/]+)/)?.[1];
    const target = post ?? (fallback ? new URL(`/recipe/${fallback}/`, page.url).toString() : null);
    if (target) {
      const parent = await tryFetch(fetcher, target);
      if ('status' in parent && parent.status >= 200 && parent.status < 300) {
        const found = (await extractRecipe(parent.html, parent.url)) ?? wprmRecipe(parent.html, parent.url);
        if (found) return { kind: 'ok', url: parent.url, found, how: 'wprm-post' };
      }
    }
  }
  const wprm = wprmRecipe(page.html, page.url);
  if (wprm) return { kind: 'ok', url: page.url, found: wprm, how: 'wprm' };
  const micro = microdataRecipe(page.html, page.url);
  if (micro) return { kind: 'ok', url: page.url, found: micro, how: 'microdata' };
  if (looksLikeLoginWall(page.html)) return { kind: 'blocked', reason: 'login_wall' };
  return { kind: 'no_recipe', page };
}

/**
 * The finished draft data for a recipe found on a page, with its photo copied to R2 (or the fallback photo when the page
 * has none). When the recipe is unusable the photo is removed and the reason says why.
 */
async function recipeDraft(c: Context<AppEnv>, id: string, found: ExtractedRecipe, fallbackImage: string | null, extra: Partial<DraftData> = {}): Promise<Made> {
  const photo = await copyMeteredPhoto(c, found.image_url ?? fallbackImage, id);
  try {
    return { data: finish({ ...found.draft, ...extra, photo_key: photo.key }) };
  } catch (e) {
    await dropMeteredPhoto(c, photo);
    return { data: null, stage: 'finish', reason: finishReason(e) };
  }
}

/**
 * The draft response: the saved draft with `strategy` (how it was read) and `recipe_page` (the recipe page a social post
 * linked to, or null). DraftData has no notes field yet, so the recipe page is returned here, not saved in the draft.
 */
async function saveUrlDraft(c: Context<AppEnv>, id: string, url: string, data: DraftData, strategy: string, recipePage: string | null = null) {
  const draft = await insertDraft(c.var.db, c.var.providers.clock.now(), {
    id, source_type: 'url', input_ref: url, data, created_by: creatorOf(c.var.session),
  });
  return c.json({ ...draft, strategy, recipe_page: recipePage }, 201);
}

/**
 * The recipe on the first usable page a caption links to (the first LINKS_TRIED, in order), as draft data that keeps the
 * social link as the source. `trace` names the links and what each gave, for the log.
 */
async function recipeFromLinks(c: Context<AppEnv>, id: string, caption: string, source: { url: string; site: SocialSite }, fallbackImage: string | null) {
  const links = captionLinks(caption).slice(0, LINKS_TRIED);
  const hosts: string[] = [];
  const results: string[] = [];
  for (const link of links) {
    hosts.push(new URL(link).hostname.replace(/^www\./, ''));
    const read = await readRecipePage(c.var.providers.fetcher, link);
    if (read.kind !== 'ok') {
      results.push(read.kind === 'fetch_failed' ? String(read.status ?? 'error') : read.kind);
      continue;
    }
    const made = await recipeDraft(c, id, read.found, fallbackImage, {
      source_url: source.url,
      source_site: `${source.site} · ${new URL(read.url).hostname.replace(/^www\./, '')}`,
    });
    results.push(made.data !== null ? 'ok' : 'unusable');
    if (made.data !== null) return { data: made.data, page: read.url, trace: `link=${hosts.join(',')} jsonld=${results.join(',')}` };
  }
  return { data: null, page: null, trace: links.length ? `link=${hosts.join(',')} jsonld=${results.join(',')}` : 'link=none' };
}

/** A draft worth saving: two ingredients, or some steps. */
const usable = (d: DraftData | null): d is DraftData => !!d && (d.ingredients.length >= 2 || d.steps.length > 0);

/** Ingredients with an amount (qty) in a draft. */
const withQty = (d: DraftData | null) => d?.ingredients.filter((i) => i.qty !== null).length ?? 0;

/** A draft's ingredient count and amount count, as the strategy records them: `14,q11`. */
const amounts = (d: DraftData | null) => `${d?.ingredients.length ?? 0},q${withQty(d)}`;

/**
 * Too few amounts to cook from: fewer than 3 ingredients with an amount, or more than half flagged missing. (A null draft,
 * such as a video with no readable caption, counts as too few.) A YouTube video's spoken transcript may have them.
 */
const weakAmounts = (d: DraftData | null) => {
  const total = d?.ingredients.length ?? 0;
  const missing = d?.ingredients.filter((i) => i.flag === 'missing').length ?? 0;
  return withQty(d) < 3 || missing * 2 > total;
};

/**
 * A social post: a recipe linked from the caption (or pasted text) first, else the caption goes through the caption extraction.
 * For YouTube, a caption with too few amounts (weakAmounts) is compared with the spoken transcript: the draft with more
 * ingredients that have an amount is kept, and a tie keeps the caption (a caption with no usable draft gives way to a usable
 * transcript). Without a usable draft nothing is saved: 422 caption_needed (502 when the model failed).
 */
async function importSocial(c: Context<AppEnv>, url: string, site: SocialSite, text: string | undefined) {
  const fetcher = c.var.providers.fetcher;
  const pasted = text && text.length >= CAPTION_MIN ? text : null;
  let peek: SocialPeek = { caption: null, image_url: null, strategy: 'none', trace: 'peek=error' };
  let peekFailed: string | null = null;
  try {
    peek = await peekSocial(site, new URL(url), fetcher, pasted === null);
  } catch (e) {
    if (e instanceof FetchRefused) return fail(c, 400, 'url_not_allowed', url, 'social', e.message);
    // the post can't be read: the caption is asked for below
    peekFailed = `peek_threw:${errName(e)}`;
  }
  const log = (...parts: string[]) => console.log(`import social ${site.toLowerCase()} ${parts.join(' ')}`);
  const caption = pasted ?? peek.caption ?? '';
  // a YouTube video with no readable caption can still have a transcript
  if (!caption && site !== 'YouTube') {
    log(peek.trace, 'strategy=none');
    return fail(c, 422, 'caption_needed', url, 'social', peekFailed ?? 'no_caption', { source_url: url, source_site: site });
  }
  const from = pasted ? 'pasted' : peek.strategy;
  const id = newId('drf');

  const linked = await recipeFromLinks(c, id, caption, { url, site }, peek.image_url);
  if (linked.data) {
    log(peek.trace, linked.trace, `strategy=${from}>recipe-link`);
    return saveUrlDraft(c, id, url, linked.data, `${from}>recipe-link`, linked.page);
  }

  const notes = [peek.trace, linked.trace];
  // the first model failure of this import (a later one keeps the first reason)
  const ai: { failed: boolean; timedOut: boolean; reason: string | null } = { failed: false, timedOut: false, reason: null };
  const extract = async (input: string): Promise<DraftData | null> => {
    try {
      return await timed(validateWithRetry(() => c.var.providers.extractor.fromCaption(input, url), 1), AI_MS);
    } catch (e) {
      if (e instanceof PlanRefused) throw e;
      ai.failed = true;
      if (isTimeout(e)) ai.timedOut = true;
      ai.reason ??= aiReason(e);
      return null;
    }
  };
  let draft = caption.length >= CAPTION_MIN ? await extract(caption) : null;
  const videoId = site === 'YouTube' ? youtubeId(new URL(url)) : null;
  let strategy = videoId ? `${from}>caption(${amounts(draft)})` : `${from}>caption`;
  if (videoId && weakAmounts(draft)) {
    const read = await youtubeTranscript(videoId, fetcher, peek.watch_html);
    if (!read.ok) {
      notes.push(`transcript=fail:${read.trace}`);
      strategy += `>transcript(fail:${read.trace})>chose-caption`;
    } else {
      notes.push(`transcript=${read.client} ${read.text.length} chars`);
      const said = await extract(`${TRANSCRIPT_HINT}\n\n${read.text}`);
      // spoken amounts are approximate: flagged here, not by the model (it only writes the ingredient lines)
      const spoken = said && { ...said, ingredients: said.ingredients.map((i) => (i.qty != null && !i.flag ? { ...i, flag: 'guessed' as const } : i)) };
      if (!spoken) {
        strategy += '>transcript(fail:extract)>chose-caption';
      } else {
        strategy += `>transcript(ok,${amounts(spoken)})`;
        if (withQty(spoken) > withQty(draft) || (!usable(draft) && usable(spoken))) {
          draft = spoken;
          strategy += '>chose-transcript';
        } else strategy += '>chose-caption';
      }
    }
  }
  if (!usable(draft)) {
    log(...notes, `strategy=none(${strategy})`);
    if (ai.timedOut) return fail(c, 504, 'timeout', url, 'social', 'timeout');
    if (ai.failed) return fail(c, 502, 'extraction_failed', url, 'social', ai.reason ?? 'ai_threw');
    return fail(c, 422, 'caption_needed', url, 'social', unusableWhy(draft, caption), { source_url: url, source_site: site });
  }

  const photo = await copyMeteredPhoto(c, peek.image_url, id);
  let data: DraftData;
  try {
    data = finish({ ...draft, source_url: url, source_site: site, photo_key: photo.key });
  } catch (e) {
    await dropMeteredPhoto(c, photo);
    log(...notes, 'strategy=extraction-failed');
    return fail(c, 502, 'extraction_failed', url, 'social', finishReason(e));
  }
  log(...notes, `strategy=${strategy}`);
  return saveUrlDraft(c, id, url, data, strategy);
}

/** Page text sent to the extractor: a draft with ingredients or steps, or the stage and reason it failed. */
async function recipeFromPageText(c: Context<AppEnv>, id: string, page: FetchedPage): Promise<Made> {
  const t = await cleanPageText(page.html, page.url);
  if (t.text.length < CAPTION_MIN) return { data: null, stage: 'text', reason: `text_too_short(${t.text.length})` };
  let draft: DraftData;
  try {
    draft = await timed(validateWithRetry(() => c.var.providers.extractor.fromCaption(t.text, page.url), 1), AI_MS);
  } catch (e) {
    if (isTimeout(e) || e instanceof PlanRefused) throw e;
    return { data: null, stage: 'ai', reason: aiReason(e) };
  }
  if (!usable(draft)) return { data: null, stage: 'ai', reason: unusableWhy(draft, t.text) };
  const photo = await copyMeteredPhoto(c, t.image_url, id);
  try {
    return { data: finish({ ...draft, source_url: page.url, source_site: new URL(page.url).hostname.replace(/^www\./, ''), photo_key: photo.key }) };
  } catch (e) {
    await dropMeteredPhoto(c, photo);
    return { data: null, stage: 'finish', reason: finishReason(e) };
  }
}

/**
 * A page that answered with a login wall, 403 or 429: read its meta tags the way a link-preview bot does (Facebook's, then
 * Google's), and when title and description hold a recipe, use that. Otherwise the draft is null and the reason says why.
 */
async function recipeFromPreview(c: Context<AppEnv>, id: string, url: string): Promise<Made> {
  let meta: Map<string, string> | null;
  try {
    meta = await previewMeta(c.var.providers.fetcher, url);
  } catch (e) {
    return { data: null, stage: 'preview', reason: `preview_threw:${errName(e)}` };
  }
  if (!meta) return { data: null, stage: 'preview', reason: 'no_preview' };
  const desc = meta.get('og:description') ?? meta.get('description') ?? '';
  if (desc.length < CAPTION_MIN) return { data: null, stage: 'preview', reason: `text_too_short(${desc.length})` };
  const text = `Title: ${meta.get('og:title') ?? ''}\nDescription: ${desc}`;
  let draft: DraftData;
  try {
    draft = await timed(validateWithRetry(() => c.var.providers.extractor.fromCaption(text, url), 1), AI_MS);
  } catch (e) {
    if (isTimeout(e) || e instanceof PlanRefused) throw e;
    return { data: null, stage: 'preview', reason: aiReason(e) };
  }
  if (!usable(draft)) return { data: null, stage: 'preview', reason: unusableWhy(draft, text) };
  const photo = await copyMeteredPhoto(c, meta.get('og:image') ?? null, id);
  try {
    return { data: finish({ ...draft, source_url: url, source_site: new URL(url).hostname.replace(/^www\./, ''), photo_key: photo.key }) };
  } catch (e) {
    await dropMeteredPhoto(c, photo);
    return { data: null, stage: 'preview', reason: finishReason(e) };
  }
}

/**
 * Any link: tracking parameters are dropped; a social/video link goes to its own reader; pasted text of CAPTION_MIN or more
 * with the link is the recipe when the page gives none; any other page goes through readRecipePage, then the extractor
 * over the page text. Typed errors: url_not_allowed 400, fetch_failed 422, blocked 422 (login wall, 403, 429 and no usable
 * preview), no_recipe_found 422, timeout 504, extraction_failed 502.
 */
async function importUrl(c: Context<AppEnv>, rawUrl: string, text: string | undefined) {
  const url = stripTracking(rawUrl);
  const site = socialSite(new URL(url));
  if (site) return importSocial(c, url, site, text);
  const res = await importPage(c, url);
  // the page gave nothing (blocked, unreachable, no recipe): pasted text with the link is the recipe
  if (text && text.length >= CAPTION_MIN && res.status >= 400 && res.status !== 400) return importText(c, text, url);
  return res;
}

async function importPage(c: Context<AppEnv>, url: string) {
  const read = await readRecipePage(c.var.providers.fetcher, url);
  if (read.kind === 'refused') return fail(c, 400, 'url_not_allowed', url, 'fetch', read.reason);
  if (read.kind === 'timeout') return fail(c, 504, 'timeout', url, 'fetch', 'timeout');
  if (read.kind === 'fetch_failed') {
    return fail(c, 422, 'fetch_failed', url, 'fetch', read.reason, read.status === undefined ? {} : { status: read.status });
  }

  const id = newId('drf');
  if (read.kind === 'blocked') {
    let preview: Made;
    try {
      preview = await recipeFromPreview(c, id, url);
    } catch {
      return fail(c, 504, 'timeout', url, 'preview', 'timeout');
    }
    if (preview.data === null) return fail(c, 422, 'blocked', url, preview.stage, `${read.reason}/${preview.reason}`);
    return saveUrlDraft(c, id, url, preview.data, 'preview-meta');
  }
  if (read.kind === 'ok') {
    const made = await recipeDraft(c, id, read.found, null);
    if (made.data !== null) return saveUrlDraft(c, id, url, made.data, read.how);
    return fail(c, 422, 'no_recipe_found', url, made.stage, made.reason);
  }
  let made: Made;
  try {
    made = await recipeFromPageText(c, id, read.page);
  } catch {
    return fail(c, 504, 'timeout', url, 'ai', 'timeout');
  }
  if (made.data === null) return fail(c, 422, 'no_recipe_found', url, made.stage, made.reason);
  console.log('import page ai-text');
  return saveUrlDraft(c, id, url, made.data, 'ai-text');
}

/** Pasted text (a caption, a message, a photo caption) through the extractor. */
async function importText(c: Context<AppEnv>, text: string, sourceUrl?: string, sourceSite?: string) {
  let raw: DraftData;
  try {
    raw = await timed(validateWithRetry(() => c.var.providers.extractor.fromCaption(text, sourceUrl), 1), AI_MS);
  } catch (e) {
    if (e instanceof PlanRefused) throw e;
    if (isTimeout(e)) return fail(c, 504, 'timeout', sourceUrl, 'ai', 'timeout');
    return fail(c, 502, 'extraction_failed', sourceUrl, 'ai', aiReason(e));
  }
  let data: DraftData;
  try {
    data = finish(raw);
  } catch (e) {
    return fail(c, 502, 'extraction_failed', sourceUrl, 'finish', finishReason(e));
  }
  if (sourceUrl) {
    data.source_url = sourceUrl;
    data.source_site = sourceSite ?? data.source_site ?? new URL(sourceUrl).hostname.replace(/^www\./, '');
  }
  const draft = await insertDraft(c.var.db, c.var.providers.clock.now(), {
    source_type: 'caption', input_ref: text.slice(0, 4000), data, created_by: creatorOf(c.var.session),
  });
  return c.json(draft, 201);
}

importRoutes.post(
  '/url',
  zValidator('json', z.object({ url: z.string().trim().url().max(2000), text: z.string().trim().max(20000).optional() })),
  (c) => {
    const { url, text } = c.req.valid('json');
    return budget(c, () => importUrl(c, url, text));
  },
);

const LINK_IN_INPUT = /https?:\/\/[^\s<>"']+/i;

/**
 * POST /api/import { input }: one entry for anything the user has. The first http(s) link in the input is imported as a
 * link (the rest of the input, if it is at least CAPTION_MIN characters, is the pasted caption); an input with no link
 * is text for the extractor (at least 10 characters). A bare address without a scheme ("site.com/recipe") counts as a link.
 */
/** The input of POST /api/import (or a shared payload): a link goes to importUrl, other text to importText. */
async function importInput(c: Context<AppEnv>, input: string) {
  let link = LINK_IN_INPUT.exec(input)?.[0];
  if (!link && !/\s/.test(input) && /^[\w-]+(\.[\w-]+)+\/\S*$|^(?:www\.)[\w.-]+\.\w+/i.test(input)) link = `https://${input}`;
  if (link) {
    link = link.replace(/[.,;:!?)\]]+$/, '');
    try {
      new URL(link);
    } catch {
      return fail(c, 400, 'url_not_allowed', null, 'input', 'invalid_url');
    }
    const rest = input.replace(LINK_IN_INPUT, ' ').replace(/\s+/g, ' ').trim();
    return importUrl(c, link, rest.length >= CAPTION_MIN ? rest : undefined);
  }
  if (input.length < 10) return fail(c, 400, 'input_too_short', null, 'input', `text_too_short(${input.length})`);
  return importText(c, input);
}

importRoutes.post('/', zValidator('json', z.object({ input: z.string().trim().min(3).max(20000) })), (c) => budget(c, () => importInput(c, c.req.valid('json').input)));

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** The text of a document sent to the extractor. */
const FILE_TEXT_MAX = 20_000;

/**
 * A text, Markdown or PDF file. Text and Markdown are read as UTF-8; a PDF goes through the provider's documentText
 * (Workers AI toMarkdown). The text then goes through the extractor like pasted text. 415 unsupported_file, 413 too_large,
 * 422 no_text_in_file (a scanned PDF, an empty file), 502 extraction_failed.
 */
export async function importFile(c: Context<AppEnv>, name: string, type: string, bytes: Uint8Array) {
  if (bytes.byteLength > MAX_FILE_BYTES) return fail(c, 413, 'too_large', null, 'file', 'too_large');
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  const mime = type.split(';')[0]!.trim().toLowerCase();
  const isPdf = (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) || (mime === 'application/pdf' && ext === 'pdf');
  const isText = !isPdf && (['txt', 'md', 'markdown', 'text'].includes(ext) || mime === 'text/plain' || mime === 'text/markdown' || mime === 'text/x-markdown');
  if (!isPdf && !isText) return fail(c, 415, 'unsupported_file', null, 'file', 'unsupported_type');

  let text = '';
  if (isPdf) {
    try {
      const copy = bytes.slice().buffer as ArrayBuffer;
      text = await timed(c.var.providers.extractor.documentText(copy, 'application/pdf', name || 'document.pdf'), DOC_MS);
    } catch (e) {
      if (e instanceof PlanRefused) throw e;
      if (isTimeout(e)) return fail(c, 504, 'timeout', null, 'file', 'timeout');
      return fail(c, 502, 'extraction_failed', null, 'file', `pdf_threw:${errName(e)}`);
    }
  } else {
    text = new TextDecoder('utf-8').decode(bytes);
  }
  text = text.replace(/\0/g, '').replace(/[ \t]+\n/g, '\n').trim();
  if (text.length < 10) return fail(c, 422, 'no_text_in_file', null, 'file', `text_too_short(${text.length})`);
  return importText(c, text.slice(0, FILE_TEXT_MAX));
}

/** POST /api/import/file (multipart, field `file`): .txt, .md or .pdf up to 10 MB. */
importRoutes.post('/file', async (c) => {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return fail(c, 400, 'file_required', null, 'file', 'file_required');
  if (file.size > MAX_FILE_BYTES) return fail(c, 413, 'too_large', null, 'file', 'too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  return budget(c, () => importFile(c, file.name, file.type, bytes));
});

/**
 * POST /api/import/shared { id }: imports what the Web Share Target stashed (routes/share.ts). One time: the stash is
 * deleted when read, and only the member who shared can read it. A shared file wins over text; text over a link.
 */
importRoutes.post('/shared', zValidator('json', z.object({ id: z.string().regex(/^[a-f0-9]{32}$/) })), async (c) => {
  const { id } = c.req.valid('json');
  const by = c.var.session?.member_id;
  const shared = by ? await takeShare(c.env, id, by) : null;
  if (!shared) return fail(c, 410, 'share_expired', null, 'share', 'share_expired');
  const file = shared.file;
  if (file) return budget(c, () => importFile(c, file.name, file.type, file.bytes));
  const input = shared.text.trim() || shared.url.trim();
  const both = [shared.url, shared.text].filter((x) => x.trim()).join('\n');
  if (!input) return fail(c, 400, 'input_too_short', null, 'share', 'empty_share');
  return budget(c, () => importInput(c, both || input));
});

importRoutes.post(
  '/caption',
  zValidator(
    'json',
    z.object({
      text: z.string().trim().min(10).max(20000),
      source_url: z.string().trim().url().max(2000).optional(),
      source_site: z.string().trim().min(1).max(200).optional(),
    }),
  ),
  (c) => {
    const { text, source_url, source_site } = c.req.valid('json');
    return budget(c, () => importText(c, text, source_url, source_site));
  },
);

importRoutes.post('/photo', async (c) => {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return fail(c, 400, 'file_required', null, 'photo', 'file_required');
  if (file.size > MAX_PHOTO_BYTES) return fail(c, 413, 'too_large', null, 'photo', 'too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(bytes);
  if (!type) return fail(c, 415, 'unsupported_image', null, 'photo', 'unsupported_type');

  let raw: DraftData;
  try {
    raw = await timed(validateWithRetry(() => c.var.providers.extractor.fromPhoto(bytes.buffer as ArrayBuffer, type.mime), 1), AI_MS);
  } catch (e) {
    if (e instanceof PlanRefused) throw e;
    if (isTimeout(e)) return fail(c, 504, 'timeout', null, 'photo', 'timeout');
    return fail(c, 502, 'extraction_failed', null, 'photo', aiReason(e));
  }
  let data: DraftData;
  try {
    data = finish(raw);
  } catch (e) {
    return fail(c, 502, 'extraction_failed', null, 'photo', finishReason(e));
  }
  const id = newId('drf');
  const inputKey = `drafts/${id}.${type.ext}`;
  await requireRoom(c, 'photo_bytes', bytes.byteLength);
  await c.env.PHOTOS.put(inputKey, bytes, { httpMetadata: { contentType: type.mime } });
  const draft = await insertDraft(c.var.db, c.var.providers.clock.now(), {
    id, source_type: 'photo', input_ref: inputKey, data, created_by: creatorOf(c.var.session),
  });
  return c.json(draft, 201);
});
