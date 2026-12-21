// What a shared link or deep link carries (/recipes/import?url=&text=&title=, ?inbox=<id>, ?shared=<id>). Pure, so it is tested.

/** A caption shorter than this is not used (the Worker's rule for social posts). */
const CAPTION_MIN = 40;

const LINK = /https?:\/\/[^\s<>"']+/i;
const LINK_ALL = /https?:\/\/[^\s<>"']+/gi;

/** The first http(s) link in url, text or title (Android often puts the link in text), without trailing punctuation. */
export function sharedLink(q: URLSearchParams): string | null {
  for (const key of ['url', 'text', 'title']) {
    const m = (q.get(key) ?? '').match(LINK);
    if (m) return m[0].replace(/[.,;:!?)\]]+$/, '');
  }
  return null;
}

/** The shared text with its links taken out, when it is long enough to be a caption (Android share, the Shortcut's text). */
export function sharedCaption(q: URLSearchParams): string | undefined {
  const rest = (q.get('text') ?? '').replace(LINK_ALL, '').trim();
  return rest.length >= CAPTION_MIN ? rest : undefined;
}

/** The id of a parked share: `inbox` (Shortcut) or `shared` (Web Share Target). Null when it isn't one. */
export function sharedId(q: URLSearchParams): string | null {
  const id = q.get('inbox') ?? q.get('shared');
  return id && /^[a-f0-9]{32}$/.test(id) ? id : null;
}

/** Everything shared as text (title + text, minus nothing): used when the share has no link. */
export function sharedText(q: URLSearchParams): string {
  return [q.get('title'), q.get('text')].filter((x): x is string => !!x && x.trim() !== '').join('\n').trim();
}

