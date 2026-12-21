import type { FetchedPage, FetchedText, PageFetcher, TextFetchOptions } from './types.ts';

/**
 * The real PageFetcher (PAGE_FETCHER=fetch): http(s) on ports 80/443 only, 10 s timeout, 2 MB cap, at most 3
 * redirects, each hop re-checked. Also fetches recipe photos (`fetchImage`, 5 MB cap) and POSTs JSON (`postJson`,
 * YouTube transcripts) under the same rules.
 * Not wired in providers/index.ts yet: see the report ("fetch: () => new FetchPageFetcher()").
 */

export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_REDIRECTS = 3;
/**
 * A current desktop Chrome user agent: many recipe sites answer a bot-looking agent with 403 or a stripped page. Page
 * fetches also send the Accept and Accept-Language a browser sends. The runtime negotiates gzip/br and decodes it.
 */
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const PAGE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

export class FetchRefused extends Error {}
/** A request that ran out of time (the page took too long to answer or to send). */
export class FetchTimeout extends Error {
  constructor() {
    super('timeout');
  }
}
/** A page fetch may take longer than a caption or transcript fetch. */
export const PAGE_TIMEOUT_MS = 15_000;

/** Throws FetchRefused unless the URL is something we are willing to request. Exported for tests. */
export function checkFetchUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new FetchRefused('invalid_url');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchRefused('scheme_not_allowed');
  if (u.username || u.password) throw new FetchRefused('credentials_not_allowed');
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  if (port !== '80' && port !== '443') throw new FetchRefused('port_not_allowed');
  // a fully qualified name ends in a dot (localhost. is localhost): compare without it
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  // IP literals, single-label names and local suffixes never serve a recipe site
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[') || !host.includes('.')) throw new FetchRefused('host_not_allowed');
  if (/\.(?:local|localhost|localdomain|internal|intranet|lan|home|corp|private)$/.test(host)) throw new FetchRefused('host_not_allowed');
  return u;
}

interface Fetched {
  url: string;
  status: number;
  contentType: string;
  bytes: Uint8Array;
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > max) throw new FetchRefused('too_large');
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new FetchRefused('too_large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * GET with manual redirects (each target re-checked), a timeout and a body cap. With `body` (a JSON string) it is a POST,
 * which is not followed across redirects: the redirect status is returned as it is. `fetchImpl` is injectable for tests.
 */
export async function safeGet(
  start: string,
  opts: { max: number; accept: string; timeoutMs?: number; userAgent?: string; headers?: Record<string, string>; body?: string; fetchImpl?: typeof fetch },
): Promise<Fetched> {
  const doFetch = opts.fetchImpl ?? fetch;
  checkFetchUrl(start);
  const signal = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  try {
    return await getLoop(start, opts, doFetch, signal);
  } catch (e) {
    if (signal.aborted || (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'))) throw new FetchTimeout();
    throw e;
  }
}

async function getLoop(
  start: string,
  opts: { max: number; accept: string; userAgent?: string; headers?: Record<string, string>; body?: string },
  doFetch: typeof fetch,
  signal: AbortSignal,
): Promise<Fetched> {
  let url = checkFetchUrl(start);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await doFetch(url.toString(), {
      method: opts.body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      signal,
      headers: {
        accept: opts.accept,
        'user-agent': opts.userAgent ?? DEFAULT_USER_AGENT,
        'accept-language': 'en-US,en;q=0.9',
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...opts.headers,
      },
      body: opts.body,
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location') && opts.body === undefined) {
      await res.body?.cancel();
      if (hop === MAX_REDIRECTS) throw new FetchRefused('too_many_redirects');
      url = checkFetchUrl(new URL(res.headers.get('location')!, url).toString());
      continue;
    }
    const bytes = await readCapped(res, opts.max);
    return { url: url.toString(), status: res.status, contentType: (res.headers.get('content-type') ?? '').toLowerCase(), bytes };
  }
  throw new FetchRefused('too_many_redirects');
}

export interface FetchedImage {
  bytes: Uint8Array;
  mime: string;
}
/** Optional capability of a PageFetcher: download the recipe photo. The mock fetcher does not have it. */
export interface ImageFetcher {
  fetchImage(url: string): Promise<FetchedImage | null>;
}
export const canFetchImage = (f: PageFetcher): f is PageFetcher & ImageFetcher =>
  typeof (f as Partial<ImageFetcher>).fetchImage === 'function';

/** Optional capability of a PageFetcher: POST a JSON body (the YouTube player API), with the same limits as fetchText. */
export interface PostFetcher {
  postJson(url: string, body: unknown, opts: TextFetchOptions): Promise<FetchedText>;
}
export const canPostJson = (f: PageFetcher): f is PageFetcher & PostFetcher =>
  typeof (f as Partial<PostFetcher>).postJson === 'function';

const asText = (r: Fetched): FetchedText => ({ url: r.url, status: r.status, contentType: r.contentType, body: new TextDecoder().decode(r.bytes) });

export class FetchPageFetcher implements PageFetcher, ImageFetcher, PostFetcher {
  constructor(private fetchImpl?: typeof fetch) {}

  async fetch(url: string): Promise<FetchedPage> {
    const r = await safeGet(url, { max: MAX_PAGE_BYTES, accept: PAGE_ACCEPT, timeoutMs: PAGE_TIMEOUT_MS, fetchImpl: this.fetchImpl });
    if (r.status === 200 && r.contentType && !/html|xml/.test(r.contentType)) throw new FetchRefused('not_html');
    const charset = /charset=([\w-]+)/.exec(r.contentType)?.[1] ?? 'utf-8';
    let html: string;
    try {
      html = new TextDecoder(charset).decode(r.bytes);
    } catch {
      html = new TextDecoder().decode(r.bytes);
    }
    return { url: r.url, status: r.status, html };
  }

  async fetchText(url: string, opts: TextFetchOptions): Promise<FetchedText> {
    return asText(await safeGet(url, { max: MAX_PAGE_BYTES, accept: opts.accept, userAgent: opts.userAgent, headers: opts.headers, fetchImpl: this.fetchImpl }));
  }

  async postJson(url: string, body: unknown, opts: TextFetchOptions): Promise<FetchedText> {
    return asText(
      await safeGet(url, { max: MAX_PAGE_BYTES, accept: opts.accept, userAgent: opts.userAgent, headers: opts.headers, body: JSON.stringify(body), fetchImpl: this.fetchImpl }),
    );
  }

  async fetchImage(url: string): Promise<FetchedImage | null> {
    try {
      const r = await safeGet(url, { max: MAX_IMAGE_BYTES, accept: 'image/*', fetchImpl: this.fetchImpl });
      return r.status === 200 && r.bytes.byteLength > 0 ? { bytes: r.bytes, mime: r.contentType.split(';')[0]!.trim() } : null;
    } catch {
      return null; // a missing photo never fails an import
    }
  }
}
