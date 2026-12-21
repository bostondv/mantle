/** Where a sign-in sends the browser when it is done. Parsed against this dummy origin, so it can only stay a path. */
const ORIGIN = 'https://x.invalid';
const MAX_LENGTH = 2048;
/** Raw or percent-encoded control characters (%00-%1F, %7F): never part of a redirect target. */
const CONTROL = /[\u0000-\u001f\u007f]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;

/**
 * The only post-sign-in targets we accept: a same-origin path with an optional query and fragment. Anything else
 * (absolute or protocol-relative URLs, backslashes, control characters, /signin, /signup, the unpaired frame page /pair and
 * the API) becomes "/". Use this on every value that comes from a request before it is stored or redirected to.
 */
export function safeNext(value: string | null | undefined): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LENGTH) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || CONTROL.test(value)) return '/';
  let url: URL;
  try {
    url = new URL(value, ORIGIN);
  } catch {
    return '/';
  }
  if (url.origin !== ORIGIN) return '/';
  const path = url.pathname.toLowerCase();
  if (path.startsWith('/signin') || path === '/signup' || path === '/signup/' || path === '/pair' || path === '/pair/' || path === '/api' || path.startsWith('/api/')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `path` with the validated `next` as its query, or `path` alone when `next` is the home page. */
export function withNext(path: string, next: string | null | undefined): string {
  const target = safeNext(next);
  return target === '/' ? path : `${path}?next=${encodeURIComponent(target)}`;
}

/** `/signin` (or `/signup`) for a sign-in that is needed or failed: keeps `next`, and adds the error code when there is one. */
export function signinPath(next: string | null | undefined, error?: string, page: '/signin' | '/signup' = '/signin'): string {
  const path = withNext(page, next);
  if (!error) return path;
  return `${path}${path.includes('?') ? '&' : '?'}error=${encodeURIComponent(error)}`;
}
