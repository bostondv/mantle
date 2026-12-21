import type { Connection, GoogleEnv } from './store.ts';
import { forgetAccessToken, getAccessToken } from './tokens.ts';

export type GoogleService = 'calendar' | 'tasks' | 'drive' | 'userinfo';

/** A Google API refusal. The message names the service and status only: never a body, token or id. */
export class GoogleApiError extends Error {
  constructor(public service: GoogleService, public status: number) {
    super(`google ${service} ${status}`);
    this.name = 'GoogleApiError';
  }
}

export interface GoogleCall {
  service: GoogleService;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** full URL, query string included */
  url: string;
  /** sent as JSON */
  body?: unknown;
  /** sent as-is (the Drive multipart upload) */
  raw?: { body: BodyInit; contentType: string };
  /** statuses returned to the caller instead of thrown (for example 404 on a missing event) */
  allow?: number[];
}

/**
 * One authenticated Google API call with the token of `conn` (the member whose connection it is). Adds the bearer token,
 * retries once with a fresh token after a 401, and returns parsed JSON (undefined for 204). Throws GoogleApiError on a
 * refusal that is not in `allow`.
 */
export async function gapi<T = unknown>(env: GoogleEnv, conn: Connection, call: GoogleCall): Promise<{ status: number; data: T | undefined }> {
  const send = async (): Promise<Response> => {
    const headers = new Headers({ authorization: `Bearer ${await getAccessToken(env, conn)}` });
    let body: BodyInit | undefined;
    if (call.raw) {
      headers.set('content-type', call.raw.contentType);
      body = call.raw.body;
    } else if (call.body !== undefined) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(call.body);
    }
    return fetch(call.url, { method: call.method ?? 'GET', headers, body });
  };

  let res = await send();
  if (res.status === 401) {
    await forgetAccessToken(env, conn.member);
    res = await send();
  }
  if (!res.ok) {
    if (!(call.allow ?? []).includes(res.status)) throw new GoogleApiError(call.service, res.status);
    return { status: res.status, data: undefined };
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') return { status: res.status, data: undefined };
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as T) : undefined };
}

const MAX_PAGES = 50;

/**
 * Every item of a paged list. Google pages with nextPageToken; `key` is the array field ('items' or 'files').
 * Capped so a bad token cannot loop forever.
 */
export async function gpaginate<T>(
  env: GoogleEnv,
  conn: Connection,
  service: GoogleService,
  url: string,
  params: Record<string, string>,
  key = 'items',
): Promise<T[]> {
  const out: T[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams(params);
    if (pageToken) q.set('pageToken', pageToken);
    const { data } = await gapi<Record<string, unknown>>(env, conn, { service, url: `${url}?${q}` });
    out.push(...(((data?.[key] as T[] | undefined) ?? [])));
    pageToken = data?.nextPageToken as string | undefined;
    if (!pageToken) return out;
  }
  throw new GoogleApiError(service, 0);
}

/** Path segment for an id that may hold characters like '@' (a calendar id is often an email address). */
export const seg = (id: string) => encodeURIComponent(id);
