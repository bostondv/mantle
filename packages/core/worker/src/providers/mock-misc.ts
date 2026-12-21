import type { DraftData, WeatherResponse } from '@fd/shared';
import type { Env } from '../env.ts';
import weatherFixture from '../../../../../fixtures/weather.json';
import captionIndex from '../../../../../fixtures/captions/index.json';
import pageIndex from '../../../../../fixtures/pages/index.json';
import socialIndex from '../../../../../fixtures/social/index.json';
import { detectHeadsUp } from '../meals/headsup.ts';
import { FetchTimeout } from './fetch-page.ts';
import { NotImplementedError } from './types.ts';
import type { Clock, FetchedPage, FetchedText, IdentityProvider, PageFetcher, RecipeExtractor, WeatherProvider } from './types.ts';

/** Fixed: Monday 2026-10-12 15:20 America/Toronto (EDT, UTC-4) = 19:20 UTC. */
export const FIXED_NOW = Date.UTC(2026, 9, 12, 19, 20, 0);

/**
 * Local test override of the fixed clock (POST /api/test/state, see routes/test.ts). Set per request from KV by the Worker
 * (loadTestState), so the dev server and the e2e server agree. null = the default FIXED_NOW. Never set outside ENV=local.
 */
let fixedNowOverride: number | null = null;
export const setFixedNowOverride = (ts: number | null) => {
  fixedNowOverride = ts;
};

export class FixedClock implements Clock {
  constructor(readonly timezone: string) {}
  readonly fixed = true;
  now() {
    return fixedNowOverride ?? FIXED_NOW;
  }
}
export class SystemClock implements Clock {
  constructor(readonly timezone: string) {}
  readonly fixed = false;
  now() {
    return Date.now();
  }
}

export class MockWeatherProvider implements WeatherProvider {
  async get(): Promise<WeatherResponse> {
    return weatherFixture as unknown as WeatherResponse;
  }
}

export class MockIdentityProvider implements IdentityProvider {
  readonly id = 'mock' as const;
  constructor(private env: Pick<Env, 'ENV'>) {}
  allowsDevSignIn() {
    return this.env.ENV === 'local';
  }
  authorizeUrl() {
    return null;
  }
  async exchangeCode(): Promise<{ email: string }> {
    throw new Error('Mock identity provider has no code exchange');
  }
}

interface CaptionEntry { file?: string; match_contains: string; draft: DraftData }

/**
 * Canned drafts: the first fixtures/captions entry whose `match` text appears in the caption, else an empty draft (no
 * ingredients or steps), as for a caption that is not a recipe.
 */
/** Stands in for the model's heads_up: the phrase scan over the canned draft, unless the fixture gives its own. */
const withHeadsUp = (d: DraftData): DraftData => ({ ...d, heads_up: d.heads_up ?? detectHeadsUp(d.ingredients, d.steps) });

export class MockRecipeExtractor implements RecipeExtractor {
  async fromCaption(text: string, sourceUrl?: string): Promise<DraftData> {
    // a test hook: a caption with this marker makes the extractor throw (import reasons, packages/core/worker/test/import.test.ts)
    if (text.includes('FAIL_EXTRACTION')) throw new Error('mock extractor failure');
    const entries = ((captionIndex as { captions?: CaptionEntry[] }).captions ?? []) as CaptionEntry[];
    const hit = entries.find((e) => text.toLowerCase().includes(e.match_contains.toLowerCase()));
    const draft = structuredClone(hit?.draft ?? { title: 'Imported recipe', servings: null, prep_minutes: null, cook_minutes: null, tags: [], ingredients: [], steps: [] });
    if (sourceUrl) draft.source_url = sourceUrl;
    return withHeadsUp(draft);
  }
  /** A PDF "converts" to fixtures/documents/lentil-soup.md; a PDF whose bytes contain EMPTY has no text (a scan). */
  async documentText(bytes: ArrayBuffer): Promise<string> {
    if (new TextDecoder('latin1').decode(bytes).includes('EMPTY')) return '';
    return Object.values(documentFiles)[0] ?? '';
  }
  async fromPhoto(): Promise<DraftData> {
    const first = ((captionIndex as { captions?: CaptionEntry[] }).captions ?? [])[0];
    return withHeadsUp(structuredClone(first?.draft ?? { title: 'Scanned recipe', servings: null, prep_minutes: null, cook_minutes: null, tags: [], ingredients: [], steps: [] }));
  }
}

const documentFiles = import.meta.glob('../../../../../fixtures/documents/lentil-soup.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const pageFiles = import.meta.glob('../../../../../fixtures/pages/*.html', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const socialFiles = import.meta.glob('../../../../../fixtures/social/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const socialFile = (name: string | undefined): string | undefined =>
  name ? Object.entries(socialFiles).find(([p]) => p.endsWith(`/${name}`))?.[1] : undefined;

interface SocialEntry { status?: number; contentType?: string; file?: string; final?: string }

/**
 * Serves saved pages: fixtures/pages/index.json maps URL -> file name. Unknown URLs give a 404 page.
 * fetchText serves fixtures/social (Instagram and YouTube pages, TikTok oEmbed and short links); see its index.json.
 * postJson serves the YouTube player API responses listed under `player` in that index.json.
 */
export class MockPageFetcher implements PageFetcher {
  async postJson(url: string, body: unknown): Promise<FetchedText> {
    const req = body as { videoId?: string; context?: { client?: { clientName?: string } } };
    const player = (socialIndex as unknown as { player: Record<string, string> }).player;
    const file = url.startsWith('https://www.youtube.com/youtubei/v1/player') ? player[`${req.videoId}/${req.context?.client?.clientName}`] : undefined;
    const text = socialFile(file);
    return text === undefined
      ? { url, status: 404, contentType: 'text/html', body: '' }
      : { url, status: 200, contentType: 'application/json', body: text };
  }

  async fetch(url: string): Promise<FetchedPage> {
    const status = (pageIndex as unknown as { status?: Record<string, number | string> }).status?.[url];
    if (status === 'timeout') throw new FetchTimeout();
    if (typeof status === 'number') return { url, status, html: '<!doctype html><title>Denied</title>' };
    const map = (pageIndex as unknown as { pages: Record<string, string> }).pages;
    const file = map[url] ?? map[url.replace(/\/$/, '')];
    const html = file ? Object.entries(pageFiles).find(([p]) => p.endsWith(`/${file.replace(/^.*\//, '')}`))?.[1] : undefined;
    return html ? { url, status: 200, html } : { url, status: 404, html: '<!doctype html><title>Not found</title>' };
  }

  async fetchText(url: string): Promise<FetchedText> {
    const e = (socialIndex as unknown as { responses: Record<string, SocialEntry> }).responses[url];
    if (!e) return { url, status: 404, contentType: 'text/html', body: '' };
    const body = e.file ? (Object.entries(socialFiles).find(([p]) => p.endsWith(`/${e.file}`))?.[1] ?? '') : '';
    return { url: e.final ?? url, status: e.status ?? 200, contentType: e.contentType ?? 'text/html; charset=utf-8', body };
  }
}

// ---- real adapters (stubs, to be implemented by the area agents) -------------------------------------

const stub = (name: string) =>
  new Proxy({}, { get: () => () => { throw new NotImplementedError(name); } });
export const notImplemented = (name: string) => stub(name) as never;
