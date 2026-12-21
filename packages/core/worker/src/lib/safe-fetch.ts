// A fetch for addresses the household gives us (calendar feeds): it never reaches anything private. The address is checked by
// its text (https, port 443, no credentials, a public host or a public IP literal), then by DNS: every address its name resolves
// to must be public, at every hop of the redirects. Responses are capped in size and in time. A refusal is a SafeFetchError
// with a short code: never the address, a body or a header (the caller logs the code only).
import { icsFixture } from './ics-fixtures.ts';

export type SafeFetchCode =
  | 'invalid_url'
  | 'scheme'
  | 'credentials'
  | 'port'
  | 'host'
  | 'private_address'
  | 'dns'
  | 'redirects'
  | 'too_large'
  | 'timeout'
  | 'network';

export class SafeFetchError extends Error {
  constructor(readonly code: SafeFetchCode) {
    super(code);
    this.name = 'SafeFetchError';
  }
}

export interface SafeFetchOptions {
  accept?: string;
  headers?: Record<string, string>;
  /** the app's own host: refused, so a feed can never point the app at itself */
  ownHost?: string;
  /** the whole request, redirects included (default 10 s) */
  timeoutMs?: number;
  /** the body cap (default 5 MB) */
  maxBytes?: number;
  /** redirects followed (default 4) */
  maxRedirects?: number;
  /** test seam: the fetch to call (default: the global fetch, looked up at call time) */
  fetchImpl?: typeof fetch;
  /** test seam: the addresses a host name resolves to (default: DNS over HTTPS through cloudflare-dns.com) */
  resolve?: (host: string) => Promise<string[]>;
  /**
   * The local mock: a loopback http address under this path is the fixture calendar of that name, read in process (no network,
   * no DNS, any port). Set only in ENV=local, by localMockOf; production never has one, so every check applies there.
   */
  localMock?: string;
}

export interface SafeFetchResult {
  status: number;
  /** the final address after redirects (never logged) */
  url: string;
  etag: string | null;
  lastModified: string | null;
  /** the body as text; empty for a 304 or any response that is not read */
  body: string;
}

export const FEED_TIMEOUT_MS = 10_000;
export const FEED_MAX_BYTES = 5 * 1024 * 1024;
export const FEED_MAX_REDIRECTS = 4;

const DOH = 'https://cloudflare-dns.com/dns-query';
/** Names that only ever mean this machine, its network or a private one. */
const LOCAL_SUFFIX = /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private)$/;

/** The IPv4 address as four numbers, or null. Dotted decimal only: the URL parser has already normalised other notations. */
function parseIpv4(s: string): number[] | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}

/** IPv4 in any notation WHATWG accepts for a host (decimal, octal, hex, fewer than four parts). Null when it is not one. */
export function parseIpv4Loose(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const values: number[] = [];
  for (const p of parts) {
    let v: number;
    if (/^0x[0-9a-f]*$/i.test(p)) v = p.length === 2 ? 0 : parseInt(p.slice(2), 16);
    else if (/^0[0-7]+$/.test(p)) v = parseInt(p, 8);
    else if (/^[1-9]\d*$|^0$/.test(p)) v = Number(p);
    else return null;
    if (!Number.isFinite(v) || v < 0) return null;
    values.push(v);
  }
  const last = values.pop()!;
  if (values.some((v) => v > 255) || last >= 256 ** (4 - values.length)) return null;
  let n = last;
  values.forEach((v, i) => (n += v * 256 ** (3 - i)));
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

/** The IPv6 address as eight 16-bit groups, or null. Accepts '::' and an embedded dotted IPv4 tail. */
export function parseIpv6(s: string): number[] | null {
  let text = s;
  let tail: number[] = [];
  const v4 = /:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const q = parseIpv4(v4[1]!);
    if (!q) return null;
    tail = [(q[0]! << 8) | q[1]!, (q[2]! << 8) | q[3]!];
    // keep the colon before the digits; drop it again unless it is half of '::' (as in '::1.2.3.4')
    text = text.slice(0, v4.index + 1);
    if (!text.endsWith('::')) text = text.slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const parse = (xs: string[]) => xs.map((x) => (/^[0-9a-f]{1,4}$/i.test(x) ? parseInt(x, 16) : NaN));
  const h = parse(head);
  const r = [...parse(rest), ...tail];
  if ([...h, ...r].some((n) => Number.isNaN(n))) return null;
  if (halves.length === 2) {
    const fill = 8 - h.length - r.length;
    if (fill < 1) return null;
    return [...h, ...new Array<number>(fill).fill(0), ...r];
  }
  return h.length + tail.length === 8 ? [...h, ...tail] : null;
}

/** Is an IPv4 address (four numbers) private, loopback, link-local, shared (CGNAT), multicast, reserved or documentation? */
export function isPrivateIpv4(q: number[]): boolean {
  const [a, b, c] = q as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Is an IPv6 address (eight groups) private: loopback, unspecified, unique-local, link-local, multicast, or an IPv4 one that is. */
export function isPrivateIpv6(g: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const embedded = [g6 >> 8, g6 & 255, g7 >> 8, g7 & 255];
  const zeroTo5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (zeroTo5) return g6 === 0 && g7 <= 1 ? true : isPrivateIpv4(embedded);
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return isPrivateIpv4(embedded); // IPv4-mapped
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isPrivateIpv4(embedded); // NAT64
  if (g0 === 0x2002) return isPrivateIpv4([g1 >> 8, g1 & 255, g2 >> 8, g2 & 255]); // 6to4
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard prefix
  if (g0 === 0x2001 && g1 === 0xdb8) return true; // documentation
  return (g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0 || (g0 & 0xff00) === 0xff00;
}

/** Private by address text: IPv4 dotted or IPv6 groups (brackets optional). Unparseable text is treated as private. */
export function isPrivateAddress(address: string): boolean {
  const text = address.replace(/^\[|\]$/g, '');
  if (text.includes(':')) {
    const g = parseIpv6(text);
    return g ? isPrivateIpv6(g) : true;
  }
  const q = parseIpv4(text);
  return q ? isPrivateIpv4(q) : true;
}

/** The local mock's path: the fixture calendars (routes/test.ts serves the same files over HTTP for a browser). */
export const LOCAL_MOCK_PATH = '/api/test/ics/';

/** Loopback http on any port: the e2e servers each run on their own port, and a subscription's address names the one it was added on. */
const LOOPBACK_HTTP = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//;

/** True for a loopback address under the local mock's path (see SafeFetchOptions.localMock). Nothing else is a mock. */
export function isLocalMock(u: URL, localMock: string | undefined): boolean {
  return localMock !== undefined && LOOPBACK_HTTP.test(u.href) && u.pathname.startsWith(localMock);
}

/** The local mock for an environment: its path in ENV=local, nothing elsewhere (production has no mock, so every check applies). */
export function localMockOf(env: { ENV?: string }): string | undefined {
  return env.ENV === 'local' ? LOCAL_MOCK_PATH : undefined;
}

/**
 * Checks an address by its text and returns it parsed. Throws SafeFetchError with the reason. A public IP literal is allowed
 * (there is no name to resolve); a name is checked again by DNS in fetchChecked.
 */
export function checkAddress(raw: string, ownHost?: string, localMock?: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SafeFetchError('invalid_url');
  }
  if (isLocalMock(u, localMock)) return u;
  if (u.protocol !== 'https:') throw new SafeFetchError('scheme');
  if (u.username || u.password) throw new SafeFetchError('credentials');
  if (u.port !== '' && u.port !== '443') throw new SafeFetchError('port');
  // a fully qualified name ends in a dot: localhost. is localhost
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw new SafeFetchError('invalid_url');
  if (ownHost && host === ownHost.toLowerCase().replace(/\.$/, '')) throw new SafeFetchError('host');
  if (host.startsWith('[')) {
    if (isPrivateAddress(host)) throw new SafeFetchError('private_address');
    return u;
  }
  const loose = parseIpv4Loose(host);
  if (loose) {
    if (isPrivateAddress(loose.join('.'))) throw new SafeFetchError('private_address');
    return u;
  }
  // a name made of numbers that the URL parser did not read as an address is refused, not guessed at
  if (/^[0-9a-fx.]+$/i.test(host) && /\d/.test(host)) throw new SafeFetchError('host');
  if (!host.includes('.') || LOCAL_SUFFIX.test(host)) throw new SafeFetchError('host');
  return u;
}

/** DNS over HTTPS: the A and AAAA addresses of a name (CNAMEs are followed by the resolver). Throws 'dns' when there are none. */
async function resolveOverHttps(host: string, doFetch: typeof fetch, signal: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for (const [type, code] of [
    ['A', 1],
    ['AAAA', 28],
  ] as const) {
    const res = await doFetch(`${DOH}?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: 'application/dns-json' }, signal });
    if (!res.ok) throw new SafeFetchError('dns');
    const body = (await res.json()) as { Answer?: { type: number; data: string }[] };
    for (const a of body.Answer ?? []) if (a.type === code) out.push(a.data);
  }
  if (out.length === 0) throw new SafeFetchError('dns');
  return out;
}

async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > max) {
    await res.body?.cancel();
    throw new SafeFetchError('too_large');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new SafeFetchError('too_large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const isRedirect = (res: Response) => [301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location');

/**
 * GET an address with every check: the text, the DNS answer of its name (every address public), manual redirects (each hop
 * checked again), the time cap for the whole request and the body cap. Never throws anything but SafeFetchError.
 */
export async function safeFetchText(start: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? FEED_TIMEOUT_MS;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  // one timer: the abort rejects the race, so a request that ignores its signal still times out
  const timedOut = new Promise<never>((_, reject) => {
    ac.signal.addEventListener('abort', () => reject(new SafeFetchError('timeout')), { once: true });
  });
  try {
    return await Promise.race([fetchChecked(start, opts, ac.signal), timedOut]);
  } catch (err) {
    if (err instanceof SafeFetchError) throw err;
    if (ac.signal.aborted) throw new SafeFetchError('timeout');
    throw new SafeFetchError('network');
  } finally {
    clearTimeout(timer);
  }
}

async function fetchChecked(start: string, opts: SafeFetchOptions, signal: AbortSignal): Promise<SafeFetchResult> {
  const doFetch: typeof fetch = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const maxRedirects = opts.maxRedirects ?? FEED_MAX_REDIRECTS;
  const maxBytes = opts.maxBytes ?? FEED_MAX_BYTES;
  let url = checkAddress(start, opts.ownHost, opts.localMock);
  for (let hop = 0; ; hop++) {
    // the local mock is answered here, from the fixtures: no request leaves the process, so no DNS and no port to reach
    const mock = opts.localMock;
    if (mock !== undefined && isLocalMock(url, mock)) return fixtureResult(url, mock, maxBytes);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host.includes(':') && !parseIpv4Loose(host)) {
      const addresses = opts.resolve ? await opts.resolve(host) : await resolveOverHttps(host, doFetch, signal);
      if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw new SafeFetchError('private_address');
    }
    const res = await doFetch(url.href, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: { ...(opts.accept ? { accept: opts.accept } : {}), ...opts.headers },
    });
    if (isRedirect(res)) {
      await res.body?.cancel();
      if (hop >= maxRedirects) throw new SafeFetchError('redirects');
      url = checkAddress(new URL(res.headers.get('location')!, url).href, opts.ownHost, opts.localMock);
      continue;
    }
    const body = res.status === 304 ? '' : await readCapped(res, maxBytes);
    return { status: res.status, url: url.href, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified'), body };
  }
}

/** A local mock address as a fetch answer: the fixture's text, or a 404 for a name the fixtures do not have. */
function fixtureResult(url: URL, mock: string, maxBytes: number): SafeFetchResult {
  const text = icsFixture(url.pathname.slice(mock.length));
  if (text === undefined) return { status: 404, url: url.href, etag: null, lastModified: null, body: '' };
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new SafeFetchError('too_large');
  return { status: 200, url: url.href, etag: null, lastModified: null, body: text };
}
