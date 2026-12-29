// Import helpers for the Add recipe sheet: links, photos (resized before upload) and friendly messages for the Worker's errors.
import type { Draft } from '@fd/shared';
import { ApiError, DEMO_UNAVAILABLE } from '../../../api.ts';
import { writeFetch } from '../../../net.ts';

/** A caption shorter than this is not used (the Worker's rule for social posts). */
export const CAPTION_MIN = 40;

/** Photos are resized so the long side is at most this (plan: "about 1568 px"). */
const MAX_PHOTO_PX = 1568;

const MESSAGES: Record<string, string> = {
  demo_unavailable: DEMO_UNAVAILABLE,
  url_not_allowed: "That link can't be opened. Paste the full address of a recipe page.",
  fetch_failed: "Couldn't reach that page. Check the link and try again.",
  no_recipe_found: "Couldn't find a recipe there. Try pasting the recipe text, or scan a photo of it.",
  input_too_short: 'Paste a link, or the recipe text.',
  extraction_failed: "Couldn't read that text. Try again, or type the recipe in.",
  unsupported_image: "That photo isn't a type we can read. Try a JPEG or PNG.",
  too_large: 'That photo is too large. Try a smaller one.',
  unreadable_photo: "That photo couldn't be read. Try another, or take it again.",
  unsupported_file: 'That file type isn’t supported. Use a PDF, a .txt or a .md file.',
  no_text_in_file: 'No text found in that file. A scanned PDF has no text to read — try a photo of the page instead.',
  share_expired: 'That shared item has expired. Share it again.',
  blocked: "That site wouldn't let us in (it wants a login). Paste the recipe text instead.",
  timeout: 'That took too long. Try again, or paste the recipe text instead.',
  import_failed: "Something went wrong on our side. Try again, or paste the recipe text instead.",
  network: 'Check the connection and try again.',
};

/** The message to show for a failed import. */
export function importMessage(e: unknown): string {
  const code = e instanceof ApiError ? e.code : e instanceof Error ? e.message : '';
  return MESSAGES[code] ?? "Couldn't import that. Try again.";
}

/** A failed photo import: the Worker's error code, and the short reason it gave (shown as "Why: ..."), when it gave one. */
export class ImportError extends ApiError {
  constructor(status: number, code: string, public reason?: string) {
    super(status, code);
  }
}

/** The Worker's reason for a failed import, when there is one. */
export function reasonOf(e: unknown): string | undefined {
  return e instanceof ImportError ? e.reason : undefined;
}

/** The address as the Worker wants it: https is assumed when the scheme was left off. Null when it isn't a web address. */
export function normaliseUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.hostname.includes('.') ? u.href : null;
  } catch {
    return null;
  }
}

/** What a link import came back with: a draft to review, a social post whose caption is needed, or a friendly error. */
export type LinkOutcome =
  | { kind: 'draft'; draft: Draft }
  | { kind: 'caption'; source_url: string; source_site: string }
  | { kind: 'error'; message: string; code?: string; reason?: string };

/** Reads a Worker answer for any import into an outcome. */
async function outcomeOf(res: Response): Promise<LinkOutcome> {
  if (res.status === 401) {
    location.href = '/signin';
    return { kind: 'error', message: importMessage(new ApiError(401, 'unauthorized')) };
  }
  const data = (await res.json().catch(() => ({}))) as Partial<Draft> & { error?: string; reason?: string; source_url?: string; source_site?: string };
  if (res.ok) return { kind: 'draft', draft: data as Draft };
  if (res.status === 422 && data.error === 'caption_needed' && data.source_url && data.source_site) {
    return { kind: 'caption', source_url: data.source_url, source_site: data.source_site };
  }
  return { kind: 'error', message: importMessage(new ApiError(res.status, data.error ?? 'error')), code: data.error ?? 'error', reason: data.reason };
}

async function postImport(path: string, body: unknown, signal?: AbortSignal): Promise<LinkOutcome> {
  let res: Response;
  try {
    res = await writeFetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    return failedFetch(signal);
  }
  return outcomeOf(res);
}

/** A fetch that threw: a timeout (the overlay aborts with a TimeoutError after 90 s) or a network failure. */
function failedFetch(signal?: AbortSignal): LinkOutcome {
  const code = (signal?.reason as { name?: string } | undefined)?.name === 'TimeoutError' ? 'timeout' : 'network';
  return { kind: 'error', message: importMessage(new ApiError(0, code)), code };
}

/**
 * POST /api/import/url. `text` (the caption shared with the link) is sent only when it is long enough to be one.
 * Never throws: every answer, including a failure, is an outcome.
 */
export function importLink(url: string, text?: string, signal?: AbortSignal): Promise<LinkOutcome> {
  return postImport('/api/import/url', text && text.length >= CAPTION_MIN ? { url, text } : { url }, signal);
}

/** POST /api/import: anything the person has (a link, a link with text, or just text). Never throws. */
export function importAny(input: string, signal?: AbortSignal): Promise<LinkOutcome> {
  return postImport('/api/import', { input }, signal);
}

/** POST /api/import/shared: what the share target or the Shortcut inbox parked under `id`. Never throws. */
export function importShared(id: string, signal?: AbortSignal): Promise<LinkOutcome> {
  return postImport('/api/import/shared', { id }, signal);
}

/** The file types the import takes (a file input's accept, and the share target's). */
export const IMPORT_FILE_ACCEPT = 'text/plain,text/markdown,.md,.txt,application/pdf,.pdf';

/** POST /api/import/file (multipart; the Worker allows that on this path). Never throws. */
export async function importFile(file: File, signal?: AbortSignal): Promise<LinkOutcome> {
  const body = new FormData();
  body.append('file', file, file.name);
  let res: Response;
  try {
    res = await writeFetch('/api/import/file', { method: 'POST', body, credentials: 'same-origin', headers: { accept: 'application/json' }, signal });
  } catch {
    return failedFetch(signal);
  }
  return outcomeOf(res);
}

/** POST /api/import/caption with the post it came from. Never throws. */
export function importCaptionText(text: string, source?: { url: string; site: string }, signal?: AbortSignal): Promise<LinkOutcome> {
  return postImport('/api/import/caption', source ? { text, source_url: source.url, source_site: source.site } : { text }, signal);
}

/** Decodes a photo, scales it to MAX_PHOTO_PX on the long side and re-encodes it as JPEG. Throws `unreadable_photo`. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const el = new Image();
      el.onload = () => ok(el);
      el.onerror = () => fail(new Error('unreadable_photo'));
      el.src = src;
    });
    const scale = Math.min(1, MAX_PHOTO_PX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('unreadable_photo');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) throw new Error('unreadable_photo');
    return blob;
  } finally {
    URL.revokeObjectURL(src);
  }
}

/**
 * POST /api/import/photo. The body is multipart, which the Worker allows on this path only, so this can't use api.post
 * (that one always sends JSON). Errors come back as ApiError with the Worker's code.
 */
export async function postPhoto(body: FormData): Promise<Draft> {
  let res: Response;
  try {
    res = await writeFetch('/api/import/photo', { method: 'POST', body, credentials: 'same-origin', headers: { accept: 'application/json' } });
  } catch {
    throw new ApiError(0, 'network', 'Network error');
  }
  if (res.status === 401) {
    location.href = '/signin';
    throw new ApiError(401, 'unauthorized');
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string; reason?: string };
    throw new ImportError(res.status, j.error ?? 'error', j.reason);
  }
  return (await res.json()) as Draft;
}
