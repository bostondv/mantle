// Fetch wrapper: same-origin JSON, typed errors, 401 -> sign-in. Always sends a JSON content type on writes
// (the Worker requires it, plus a matching Origin which browsers add themselves).
import type { PlanRefusal } from '@fd/shared';
import { toast } from '@fd/ui';
import { reportPlanLimit, reportPlanRequired } from './extensions.ts';
import { getNativeBridge, resolveApiUrl, type NativeBridge } from './native.ts';
import { forgetBoot, reachable, trackWrite } from './net.ts';

/** The JSON body of an error answer: `error` is the code, `message` (optional) the sentence to show. */
export type ErrorBody = { error?: unknown; message?: unknown; [key: string]: unknown };

export const DEMO_UNAVAILABLE = "This isn't available in the demo.";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    /** The whole error body, for the fields a refusal carries (a plan_limit names its room and cap). */
    public detail: ErrorBody | null = null,
  ) {
    super(message ?? code);
    this.name = 'ApiError';
    // said here, once for every way a request is made (identical toasts do not stack)
    if (code === 'demo_unavailable') toast(DEMO_UNAVAILABLE, { kind: 'error' });
  }
  /** Network errors and 5xx are worth retrying; 4xx are not. */
  get retryable() {
    return this.status === 0 || this.status >= 500;
  }
}

export interface Fetched<T> {
  data: T | undefined;
  etag: string | null;
  notModified: boolean;
}

// Requests still in flight when the page goes away are cancelled by us first. Left to the browser, WebKit reports each
// one as an uncaught "Fetch API cannot load ... due to access control checks" error even though the caller catches it.
const pending = new Set<AbortController>();
let leaving = false;
const abortAll = () => {
  leaving = true;
  for (const c of pending) c.abort();
  pending.clear();
};
// beforeunload can be cancelled (the unsaved-edits prompt): then the page carries on, so the flag clears after a moment.
window.addEventListener('beforeunload', () => {
  abortAll();
  setTimeout(() => (leaving = false), 2000);
});
window.addEventListener('pagehide', (e) => {
  if (!e.persisted) abortAll();
});
window.addEventListener('pageshow', () => (leaving = false));

async function request<T>(method: string, path: string, body?: unknown, etag?: string | null): Promise<Fetched<T>> {
  if (leaving && method === 'GET') throw new ApiError(0, 'network', 'Page is closing');
  const ctl = new AbortController();
  // only reads are cancelled on the way out: a write already sent should still arrive
  if (method === 'GET') pending.add(ctl);
  try {
    const run = () => send<T>(ctl, method, path, body, etag);
    return await (method === 'GET' ? run() : trackWrite(run));
  } finally {
    pending.delete(ctl);
  }
}

async function prepareFetch(
  path: string,
  headers: Record<string, string>,
): Promise<{ url: string; credentials: RequestCredentials; bridge: NativeBridge | null }> {
  const bridge = getNativeBridge();
  if (!bridge) return { url: path, credentials: 'same-origin', bridge: null };
  const token = await bridge.getToken();
  if (token) headers['authorization'] = `Bearer ${token}`;
  return { url: resolveApiUrl(path), credentials: 'omit', bridge };
}

function handleUnauthorized(bridge: NativeBridge | null): never {
  forgetBoot();
  if (bridge) bridge.onUnauthorized();
  else location.href = '/signin';
  throw new ApiError(401, 'unauthorized');
}

async function send<T>(ctl: AbortController, method: string, path: string, body?: unknown, etag?: string | null): Promise<Fetched<T>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') headers['content-type'] = 'application/json';
  if (etag) headers['if-none-match'] = etag;
  const { url, credentials, bridge } = await prepareFetch(path, headers);
  let res: Response;
  try {
    res = await fetch(url, { method, headers, credentials, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal });
  } catch {
    // leaving the page is not a network failure
    if (!leaving) reachable(false);
    throw new ApiError(0, 'network', 'Network error');
  }
  reachable(true);
  if (res.status === 304) return { data: undefined, etag: etag ?? null, notModified: true };
  if (res.status === 401) handleUnauthorized(bridge);
  if (!res.ok) throw await refusal(res);
  let data: T | undefined;
  try {
    data = res.status === 204 ? undefined : ((await res.json()) as T);
  } catch {
    // the body was cut off (the connection dropped, or the page is going away)
    if (!leaving) reachable(false);
    throw new ApiError(0, 'network', 'Network error');
  }
  return { data, etag: res.headers.get('etag'), notModified: false };
}

/** An error answer as an ApiError: its code, the sentence the Worker wrote (if any) and the whole body. */
async function refusal(res: Response): Promise<ApiError> {
  let body: ErrorBody | null = null;
  try {
    body = (await res.json()) as ErrorBody;
  } catch {
    /* not JSON */
  }
  const code = typeof body?.error === 'string' ? body.error : 'error';
  // a write the plan refuses (402): the product's onLimit answers a full room, its onPlanRequired a household whose plan has ended
  // (a toast by default); the caller still gets the error
  if (res.status === 402 && code === 'plan_limit') reportPlanLimit(body as unknown as PlanRefusal);
  if (res.status === 402 && code === 'plan_required') reportPlanRequired(body as unknown as PlanRefusal);
  return new ApiError(res.status, code, typeof body?.message === 'string' ? body.message : undefined, body);
}

/** A file answer (GET, e.g. the household export): its bytes and the name the Worker gave it in Content-Disposition. */
async function file(path: string): Promise<{ blob: Blob; filename: string | null }> {
  const headers: Record<string, string> = { accept: '*/*' };
  const { url, credentials, bridge } = await prepareFetch(path, headers);
  let res: Response;
  try {
    res = await fetch(url, { credentials, headers });
  } catch {
    if (!leaving) reachable(false);
    throw new ApiError(0, 'network', 'Network error');
  }
  reachable(true);
  if (res.status === 401) handleUnauthorized(bridge);
  if (!res.ok) throw await refusal(res);
  const filename = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? null;
  return { blob: await res.blob(), filename };
}

export const api = {
  file,
  get: <T>(path: string, etag?: string | null) => request<T>('GET', path, undefined, etag),
  getData: async <T>(path: string) => (await request<T>('GET', path)).data as T,
  post: async <T>(path: string, body?: unknown) => (await request<T>('POST', path, body ?? {})).data as T,
  patch: async <T>(path: string, body?: unknown) => (await request<T>('PATCH', path, body ?? {})).data as T,
  put: async <T>(path: string, body?: unknown) => (await request<T>('PUT', path, body ?? {})).data as T,
  del: async <T = void>(path: string) => (await request<T>('DELETE', path, {})).data as T,
};
