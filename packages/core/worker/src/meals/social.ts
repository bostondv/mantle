import { canPostJson, FetchRefused } from '../providers/fetch-page.ts';
import type { FetchedText, PageFetcher } from '../providers/types.ts';
import { decodeEntities } from './jsonld.ts';

/**
 * Social posts (plan section 5, "Import"). The caption comes from what the post's public page says, never from logging in,
 * and each read is best effort: a page that can't be read gives no caption, and the caller asks for the caption instead.
 *  - Instagram (/p/, /reel/, /reels/): the embed page (/embed/captioned/, read with a desktop browser user agent) has the
 *    full caption and the photo. Without a caption there, og:description (read as the Slackbot link preview, which is cut
 *    to about 120 characters when logged out) and og:image.
 *  - TikTok (tiktok.com, m.tiktok.com, vm/vt short links): the video page's embedded JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__`,
 *    itemStruct.desc = full caption, video.cover = photo). TikTok's oEmbed no longer returns a title, so it is only the last
 *    resort. A short link is followed first to find the video (and its body is the video page).
 *  - YouTube (youtu.be/ID, youtube.com/shorts/ID, watch?v=ID): the watch page's `shortDescription` (the recipe is
 *    usually there), then og:description, then oEmbed `title`. The photo is the video's hqdefault thumbnail.
 *    youtubeTranscript() gives the spoken transcript (player API), which the caller reads when the caption has too few amounts.
 * captionLinks() finds the recipe links in a caption or description; the caller tries those pages first.
 */

export type SocialSite = 'Instagram' | 'TikTok' | 'YouTube';

/** A caption shorter than this is not enough for a recipe: the caller asks for one. */
export const CAPTION_MIN = 40;

const LINK_PREVIEW_UA = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)';
const FACEBOOK_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
/** Sent with the watch page so a consent interstitial is skipped (no Google account is involved). */
const YOUTUBE_COOKIE = 'CONSENT=YES+1';

const YOUTUBE_HOST = /^(?:www\.|m\.)?youtube\.com$/;
const TIKTOK_HOST = /^(?:www\.|m\.)?tiktok\.com$/;
const TIKTOK_SHORT = /^v[mt]\.tiktok\.com$/;

/** Social and link-in-bio sites: their pages have no recipe to import, so a link to one is never followed. */
const NO_RECIPE_HOSTS = ['instagram.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'linktr.ee', 'beacons.ai'];
const LINK_IN_TEXT = /https?:\/\/[^\s<>"'“”]+/gi;

/** The 11-character video id of a YouTube link we handle, or null. */
export function youtubeId(u: URL): string | null {
  const h = u.hostname.toLowerCase();
  let id: string | null = null;
  if (h === 'youtu.be') id = u.pathname.split('/')[1] ?? null;
  else if (YOUTUBE_HOST.test(h)) {
    const [, first, second] = u.pathname.split('/');
    if (first === 'shorts') id = second ?? null;
    else if (u.pathname === '/watch') id = u.searchParams.get('v');
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** The site a pasted link belongs to, or null for everything else (which is read as a recipe page). */
export function socialSite(u: URL): SocialSite | null {
  const h = u.hostname.toLowerCase();
  if (/^(?:www\.|m\.)?instagram\.com$/.test(h) && /^\/(?:p|reel|reels)\/[^/]+/.test(u.pathname)) return 'Instagram';
  if (TIKTOK_HOST.test(h) || TIKTOK_SHORT.test(h)) return 'TikTok';
  if (youtubeId(u)) return 'YouTube';
  return null;
}

/** The embed page of an Instagram post: /reels/ is the same post as /reel/. */
export function instagramEmbedUrl(u: URL): string {
  const [, kind, code] = u.pathname.split('/');
  return `https://www.instagram.com/${kind === 'p' ? 'p' : 'reel'}/${code}/embed/captioned/`;
}

/**
 * The full caption of an Instagram embed page: the Caption div with the username line and the "View all N comments" link
 * dropped, <br> as a line break, entities decoded. Null when the page has no caption.
 */
export function instagramEmbedCaption(html: string): string | null {
  const m = /<div class="Caption">([\s\S]*?)<\/div>/.exec(html);
  if (!m) return null;
  const body = m[1]!
    .split('<div class="CaptionComments"')[0]!
    .replace(/<a class="CaptionUsername"[\s\S]*?<\/a>/, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  const text = decodeEntities(body)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && !/^view all [\d,.]+[km]? comments$/i.test(line))
    .join('\n');
  return text || null;
}

/** The photo of an Instagram embed page (`img.EmbeddedMediaImage`), absolute, or null. */
export function instagramEmbedImage(html: string): string | null {
  const src = /<img class="EmbeddedMediaImage"[^>]*?\ssrc="([^"]+)"/.exec(html)?.[1];
  if (!src) return null;
  try {
    const u = new URL(decodeEntities(src.trim()));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** og:description on an Instagram post: `21K likes, 37K comments: "caption"` (older: `... - user on date: "caption"`). */
export function instagramCaption(description: string): string | null {
  const body = description
    .replace(/^\s*[\d.,]+[KkMm]?\s+likes?(?:,\s*[\d.,]+[KkMm]?\s+comments?)?(?:\s+-\s+.*?\son\s[^:]*)?:\s*/i, '')
    .trim()
    .replace(/^["“]+/, '')
    .replace(/["”]+$/, '')
    .trim();
  return body || null;
}

/**
 * The http(s) links in a caption or description, in order and without repeats, minus the social and link-in-bio sites.
 * Trailing punctuation is not part of a link.
 */
export function captionLinks(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.match(LINK_IN_TEXT) ?? []) {
    let u: URL;
    try {
      u = new URL(raw.replace(/[.,;:!?)\]]+$/, ''));
    } catch {
      continue;
    }
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    if (NO_RECIPE_HOSTS.some((d) => h === d || h.endsWith(`.${d}`))) continue;
    if (!out.includes(u.toString())) out.push(u.toString());
  }
  return out;
}

/**
 * The description of a YouTube watch page: the `shortDescription` string in ytInitialPlayerResponse. The value is a
 * JSON string literal in the page, so JSON.parse decodes its \n and \uXXXX escapes.
 */
export function youtubeDescription(html: string): string | null {
  const m = /"shortDescription":("(?:[^"\\]|\\.)*")/.exec(html);
  if (!m) return null;
  try {
    const v: unknown = JSON.parse(m[1]!);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/** The YouTube player API, and the clients a transcript is asked for, in order: the Android app, then iOS. */
const YOUTUBE_PLAYER = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const TRANSCRIPT_CLIENTS = [
  { name: 'ANDROID', version: '20.10.38', ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)' },
  { name: 'IOS', version: '20.10.4', ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X)' },
];
/** The transcript is cut to this many characters before the extractor reads it. */
export const TRANSCRIPT_MAX = 20_000;
/** Put ahead of a transcript: it is speech, so amounts are approximate. */
export const TRANSCRIPT_HINT = 'This is the spoken transcript of a video, not written text: amounts may be approximate.';

export interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

/** The caption tracks in a player API response. Empty when the video is not playable or has none. */
export function captionTracks(body: string): CaptionTrack[] {
  try {
    const v = JSON.parse(body) as {
      playabilityStatus?: { status?: string };
      captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: Partial<CaptionTrack>[] } };
    };
    if (v.playabilityStatus?.status !== 'OK') return [];
    return (v.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []).flatMap((t) =>
      typeof t.baseUrl === 'string' ? [{ baseUrl: t.baseUrl, languageCode: t.languageCode ?? '', kind: t.kind }] : [],
    );
  } catch {
    return [];
  }
}

/** The track to read: English written by a person, else English generated (asr), else the first track. */
export function pickCaptionTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  const english = tracks.filter((t) => t.languageCode.toLowerCase().startsWith('en'));
  return english.find((t) => t.kind !== 'asr') ?? english[0] ?? tracks[0] ?? null;
}

/**
 * The caption tracks listed in a watch page's ytInitialPlayerResponse (`"captionTracks":[...]`). The array is cut out by
 * bracket matching (strings respected) and parsed as JSON, which decodes the \u0026 in baseUrl. Empty when there are none.
 */
export function watchCaptionTracks(html: string): CaptionTrack[] {
  const at = html.indexOf('"captionTracks":[');
  if (at < 0) return [];
  const start = at + '"captionTracks":'.length;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) {
      try {
        const arr = JSON.parse(html.slice(start, i + 1)) as Partial<CaptionTrack>[];
        return arr.flatMap((t) => (typeof t.baseUrl === 'string' ? [{ baseUrl: t.baseUrl, languageCode: t.languageCode ?? '', kind: t.kind }] : []));
      } catch {
        return [];
      }
    }
  }
  return [];
}

/** The text of a `fmt=json3` timedtext document (events of segs of utf8). Null when there is none. */
export function json3Text(body: string): string | null {
  try {
    const v = JSON.parse(body) as { events?: { segs?: { utf8?: string }[] }[] };
    const parts = (v.events ?? []).map((e) => (e.segs ?? []).map((g) => g.utf8 ?? '').join('').replace(/\s+/g, ' ').trim()).filter(Boolean);
    return parts.length ? parts.join(' ') : null;
  } catch {
    return null;
  }
}

/**
 * The text of a timedtext document: `<text start dur>` segments, or `<p>` segments of `<s>` words (the newer format).
 * Tags are dropped, entities decoded, whitespace collapsed. Null when there is no text.
 */
export function transcriptText(xml: string): string | null {
  const segments: string[] = [];
  for (const m of xml.matchAll(/<(text|p)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    const s = decodeEntities(m[2]!.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    if (s) segments.push(s);
  }
  return segments.length ? segments.join(' ') : null;
}

/** A transcript that was read (and the client that read it), or why no client gave one, for the strategy and the log. */
export type TranscriptRead = { ok: true; client: string; text: string } | { ok: false; trace: string };

/** The playabilityStatus of a player API response (OK, LOGIN_REQUIRED, ...), or 'unparsed'. */
export function playabilityStatus(body: string): string {
  try {
    const status = (JSON.parse(body) as { playabilityStatus?: { status?: unknown } }).playabilityStatus?.status;
    return typeof status === 'string' ? status : 'unparsed';
  } catch {
    return 'unparsed';
  }
}

/**
 * The spoken transcript of a YouTube video, read from the player API with the Android client, then the iOS one. Best
 * effort: a client that fails or has no English or other track moves on to the next. `trace` names what each client
 * returned, e.g. `android=LOGIN_REQUIRED,ios=player-404`.
 */
export async function youtubeTranscript(id: string, fetcher: PageFetcher, watchHtml?: string): Promise<TranscriptRead> {
  if (!canPostJson(fetcher)) return { ok: false, trace: 'no-post' };
  const tried: string[] = [];
  for (const client of TRANSCRIPT_CLIENTS) {
    const name = client.name.toLowerCase();
    try {
      const player = await fetcher.postJson(
        YOUTUBE_PLAYER,
        { context: { client: { clientName: client.name, clientVersion: client.version, hl: 'en' } }, videoId: id },
        { accept: 'application/json', userAgent: client.ua },
      );
      if (player.status !== 200) {
        tried.push(`${name}=player-${player.status}`);
        continue;
      }
      const track = pickCaptionTrack(captionTracks(player.body));
      if (!track) {
        const status = playabilityStatus(player.body);
        tried.push(`${name}=${status === 'OK' ? 'no-track' : status}`);
        continue;
      }
      if (!/(^|\.)youtube\.com$/.test(new URL(track.baseUrl).hostname)) {
        tried.push(`${name}=track-host`);
        continue;
      }
      const xml = await fetcher.fetchText(track.baseUrl, { accept: '*/*', userAgent: client.ua });
      const text = xml.status === 200 ? transcriptText(xml.body) : null;
      if (text) return { ok: true, client: name, text: text.slice(0, TRANSCRIPT_MAX) };
      tried.push(`${name}=${xml.status === 200 ? 'no-text' : `timedtext-${xml.status}`}`);
    } catch {
      tried.push(`${name}=error`);
    }
  }
  // last resort: the caption tracks listed on the watch page, read as json3 (then the default format)
  const track = watchHtml ? pickCaptionTrack(watchCaptionTracks(watchHtml)) : null;
  if (track) {
    try {
      const base = new URL(track.baseUrl);
      if (!/(^|\.)youtube\.com$/.test(base.hostname)) return { ok: false, trace: `${tried.join(',')},watch=track-host` };
      for (const fmt of ['json3', null]) {
        const u = new URL(track.baseUrl);
        if (fmt) u.searchParams.set('fmt', fmt);
        const res = await fetcher.fetchText(u.toString(), { accept: '*/*', userAgent: DESKTOP_UA, headers: { cookie: YOUTUBE_COOKIE } });
        const text = res.status === 200 ? (res.body.trimStart().startsWith('{') ? json3Text(res.body) : transcriptText(res.body)) : null;
        if (text) return { ok: true, client: 'watch', text: text.slice(0, TRANSCRIPT_MAX) };
      }
      tried.push('watch=no-text');
    } catch {
      tried.push('watch=error');
    }
  }
  return { ok: false, trace: tried.join(',') };
}

/** The og:/twitter: style meta tags of a page, first value per name. The parser leaves entities (&quot;) in attribute values, so they are decoded here. */
export async function metaTags(html: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await new HTMLRewriter()
    .on('meta', {
      element(el) {
        const key = (el.getAttribute('property') ?? el.getAttribute('name') ?? '').toLowerCase();
        const value = el.getAttribute('content');
        if (key && value !== null && !out.has(key)) out.set(key, decodeEntities(value.trim()));
      },
    })
    .transform(new Response(html))
    .text();
  return out;
}

/**
 * The caption in an Instagram page's meta tags: og:description (`21K likes, 37K comments: "caption"`), else og:title
 * (`Name on Instagram: "caption"`), else the plain description. Null when none holds a quoted or long caption.
 */
export function instagramMetaCaption(meta: Map<string, string>): string | null {
  const og = meta.get('og:description');
  const fromDesc = og ? instagramCaption(og) : null;
  if (fromDesc) return fromDesc;
  const title = meta.get('og:title');
  const q = title ? /on Instagram:\s*["“](.+)["”]\s*$/s.exec(title)?.[1]?.trim() : null;
  if (q && q.length >= CAPTION_MIN) return q;
  const plain = meta.get('description');
  return plain ? instagramCaption(plain) : null;
}

/**
 * The meta tags of a page that answered a browser with a login wall or 403/429, read as a link-preview bot would
 * (Facebook's, then Google's). Null when neither gets a 200.
 */
export async function previewMeta(fetcher: PageFetcher, url: string): Promise<Map<string, string> | null> {
  for (const userAgent of [FACEBOOK_UA, GOOGLEBOT_UA]) {
    try {
      const res = await fetcher.fetchText(url, { accept: 'text/html', userAgent });
      if (res.status === 200) {
        const meta = await metaTags(res.body);
        if (meta.size) return meta;
      }
    } catch (e) {
      if (e instanceof FetchRefused) throw e;
    }
  }
  return null;
}

/** The title and thumbnail of an oEmbed JSON document. Anything else reads as empty. */
export function oembedOf(body: string): { title: string | null; thumbnail: string | null } {
  try {
    const v = JSON.parse(body) as { title?: unknown; thumbnail_url?: unknown };
    const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);
    return { title: text(v.title), thumbnail: text(v.thumbnail_url) };
  } catch {
    return { title: null, thumbnail: null };
  }
}

export interface SocialPeek {
  /** the caption; the caller checks it against CAPTION_MIN. Null when the page gave none. */
  caption: string | null;
  /** the photo's absolute URL, or null */
  image_url: string | null;
  /** which read gave the caption, for the draft's `strategy` and the log: 'none' when there is no caption */
  strategy: string;
  /** what each request returned, for the log: statuses and caption lengths, never the text */
  trace: string;
  /** YouTube only: the watch page, whose player response lists caption tracks (youtubeTranscript's last resort) */
  watch_html?: string;
}

/** The title of a YouTube watch page: videoDetails.title in ytInitialPlayerResponse. */
export function youtubeTitle(html: string): string | null {
  const m = /"videoDetails":\{[^]*?"title":("(?:[^"\\]|\\.)*")/.exec(html);
  if (!m) return null;
  try {
    const v: unknown = JSON.parse(m[1]!);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/** The caption and cover photo in a TikTok video page's rehydration JSON, or nulls when the page doesn't have them. */
export function tiktokPageData(html: string): { caption: string | null; image: string | null } {
  const m = /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([^]*?)<\/script>/.exec(html);
  if (!m) return { caption: null, image: null };
  try {
    const data = JSON.parse(m[1]!) as { __DEFAULT_SCOPE__?: Record<string, { itemInfo?: { itemStruct?: { desc?: unknown; video?: { originCover?: unknown; cover?: unknown } } } }> };
    const item = data.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
    const text = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : null);
    return { caption: text(item?.desc), image: text(item?.video?.originCover) ?? text(item?.video?.cover) };
  } catch {
    return { caption: null, image: null };
  }
}

/** Reads a social post's public page. `wantCaption` false skips the caption (a caption was pasted), so only the photo is
 * fetched. Throws FetchRefused (a link that must not be requested). Any other failure reads as no caption. */
export async function peekSocial(site: SocialSite, url: URL, fetcher: PageFetcher, wantCaption: boolean): Promise<SocialPeek> {
  const get = async (target: string, opts: Parameters<PageFetcher['fetchText']>[1]): Promise<FetchedText | null> => {
    try {
      return await fetcher.fetchText(target, opts);
    } catch (e) {
      if (e instanceof FetchRefused) throw e;
      return null;
    }
  };
  const none = (trace: string): SocialPeek => ({ caption: null, image_url: null, strategy: 'none', trace });
  const note = (caption: string | null) => (!wantCaption ? 'caption=skipped' : caption ? `caption=${caption.length} chars` : 'caption=none');

  if (site === 'Instagram') {
    const embed = await get(instagramEmbedUrl(url), { accept: 'text/html', userAgent: DESKTOP_UA });
    const embedBody = embed?.status === 200 ? embed.body : null;
    const embedCaption = wantCaption && embedBody ? instagramEmbedCaption(embedBody) : null;
    const embedImage = embedBody ? instagramEmbedImage(embedBody) : null;
    const trace = [`embed=${embed?.status ?? 'error'}`];
    if (embedImage && (embedCaption || !wantCaption)) {
      return { caption: embedCaption, image_url: embedImage, strategy: 'instagram-embed', trace: [...trace, note(embedCaption)].join(' ') };
    }

    // link-preview bots are served the page's meta tags even when a browser gets a login wall
    let image = embedImage;
    let metaCaption: string | null = null;
    if (!embedCaption || !embedImage) {
      for (const [name, userAgent] of [['og', LINK_PREVIEW_UA], ['fb', FACEBOOK_UA], ['bot', GOOGLEBOT_UA]] as const) {
        const page = await get(url.toString(), { accept: 'text/html', userAgent });
        trace.push(`${name}=${page?.status ?? 'error'}`);
        const meta = page?.status === 200 ? await metaTags(page.body) : new Map<string, string>();
        image ??= meta.get('og:image') ?? null;
        if (wantCaption && !metaCaption) metaCaption = instagramMetaCaption(meta);
        if ((metaCaption || !wantCaption) && image) break;
      }
    }
    const caption = embedCaption ?? metaCaption;
    return {
      caption,
      image_url: image,
      strategy: embedCaption ? 'instagram-embed' : 'instagram-og',
      trace: [...trace, note(caption)].join(' '),
    };
  }

  if (site === 'TikTok') {
    let video = url;
    let html: string | null = null;
    if (TIKTOK_SHORT.test(url.hostname.toLowerCase())) {
      const followed = await get(url.toString(), { accept: 'text/html', userAgent: DESKTOP_UA });
      if (!followed) return none('short=error');
      video = new URL(followed.url);
      if (socialSite(video) !== 'TikTok') return none('short=not-tiktok');
      if (followed.status === 200 && tiktokPageData(followed.body).caption) html = followed.body;
    }
    if (html === null) {
      const page = await get(video.toString(), { accept: 'text/html', userAgent: DESKTOP_UA });
      html = page?.status === 200 ? page.body : '';
    }
    const fromPage = tiktokPageData(html);
    if (fromPage.caption) {
      return { caption: wantCaption ? fromPage.caption : null, image_url: fromPage.image, strategy: 'tiktok-page', trace: `page=200 ${note(wantCaption ? fromPage.caption : null)}` };
    }
    const oembed = await get(`https://www.tiktok.com/oembed?url=${encodeURIComponent(video.toString())}`, { accept: 'application/json' });
    if (oembed?.status !== 200) return none(`page=none oembed=${oembed?.status ?? 'error'}`);
    const { title, thumbnail } = oembedOf(oembed.body);
    return { caption: wantCaption ? title : null, image_url: thumbnail ?? fromPage.image, strategy: 'tiktok-oembed', trace: `page=none oembed=200 ${note(wantCaption ? title : null)}` };
  }

  const id = youtubeId(url);
  if (!id) return none('id=none');
  const watch = `https://www.youtube.com/watch?v=${id}`;
  const thumbnail = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  if (!wantCaption) return { caption: null, image_url: thumbnail, strategy: 'none', trace: 'caption=skipped' };

  const page = await get(watch, { accept: 'text/html,application/xhtml+xml', userAgent: DESKTOP_UA, headers: { 'accept-language': 'en', cookie: YOUTUBE_COOKIE } });
  const html = page?.status === 200 ? page.body : '';
  const trace = `watch=${page?.status ?? 'error'}`;
  const description = youtubeDescription(html);
  if (description && description.length >= CAPTION_MIN) {
    const title = youtubeTitle(html);
    const caption = title && !description.startsWith(title) ? `${title}\n\n${description}` : description;
    return { caption, image_url: thumbnail, strategy: 'youtube-watch', trace: `${trace} ${note(description)}`, watch_html: html };
  }
  const og = (await metaTags(html)).get('og:description') ?? null;
  if (og && og.length >= CAPTION_MIN) return { caption: og, image_url: thumbnail, strategy: 'youtube-og', trace: `${trace} og ${note(og)}`, watch_html: html };
  const oembed = await get(`https://www.youtube.com/oembed?url=${encodeURIComponent(watch)}&format=json`, { accept: 'application/json' });
  const title = oembed?.status === 200 ? oembedOf(oembed.body).title : null;
  return { caption: title, image_url: thumbnail, strategy: 'youtube-oembed', trace: `${trace} oembed=${oembed?.status ?? 'error'} ${note(title)}`, watch_html: html };
}
