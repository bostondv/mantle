// Signals-based keyed cache: useQuery(key, fetcher), ETag polling every 60 s (paused while the tab is hidden),
// optimistic mutate() with rollback, and retry. Keys are API paths ('/api/household') unless you pass a fetcher.
import { effect, signal, type Signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { api, ApiError } from './api.ts';
import { asleep } from './device/settings.ts';
import { online, trackWrite } from './net.ts';

const POLL_MS = 60_000;

interface Entry<T = unknown> {
  data: Signal<T | undefined>;
  error: Signal<Error | undefined>;
  loading: Signal<boolean>;
  etag: string | null;
  fetcher: (etag: string | null) => Promise<{ data: T | undefined; etag: string | null; notModified: boolean }>;
  subs: number;
  timer: ReturnType<typeof setInterval> | null;
  /** the fetch loop out now (null when idle); refresh() calls that come meanwhile share it */
  inflight: Promise<void> | null;
  /** the version the request out now started at */
  inflightVersion: number;
  /** a write landed after the request out now started: the loop fetches once more instead of settling on that answer */
  again: boolean;
  /** bumped by every write (mutate, setData) so an answer that started before it is not applied over the newer value */
  version: number;
}

const cache = new Map<string, Entry>();

function entry<T>(key: string, fetcher?: (etag: string | null) => Promise<{ data: T | undefined; etag: string | null; notModified: boolean }>): Entry<T> {
  let e = cache.get(key) as Entry<T> | undefined;
  if (!e) {
    e = {
      data: signal<T | undefined>(undefined),
      error: signal<Error | undefined>(undefined),
      loading: signal(false),
      etag: null,
      fetcher: fetcher ?? ((etag) => api.get<T>(key, etag)),
      subs: 0,
      timer: null,
      inflight: null,
      inflightVersion: 0,
      again: false,
      version: 0,
    };
    cache.set(key, e as Entry);
  } else if (fetcher) {
    e.fetcher = fetcher;
  }
  return e;
}

/** Refreshes `key`. Shares the fetch out now, unless a write landed since it started: then one more fetch follows it. */
export function refresh(key: string): Promise<void> {
  const e = cache.get(key);
  if (!e) return Promise.resolve();
  if (e.inflight) {
    // the answer in flight may not include that write: the loop fetches once more after it (callers share that fetch)
    if (e.inflightVersion !== e.version) e.again = true;
    return e.inflight;
  }
  e.inflight = fetchLoop(e);
  return e.inflight;
}

/**
 * Fetches until the last answer was not overtaken by a write. An answer that a write overtook is dropped and the loop fetches
 * again, so a stale value is never left on screen; every caller sharing the loop resolves after the fresh answer.
 */
async function fetchLoop(e: Entry): Promise<void> {
  e.loading.value = e.data.value === undefined;
  try {
    do {
      e.again = false;
      await fetchOnce(e);
    } while (e.again);
  } finally {
    // no await between the last check and here, so a refresh() from now on starts a new loop
    e.loading.value = false;
    e.inflight = null;
  }
}

async function fetchOnce(e: Entry): Promise<void> {
  const v = e.version;
  e.inflightVersion = v;
  try {
    const r = await e.fetcher(e.etag);
    if (v !== e.version) {
      e.again = true;
      return;
    }
    if (r.notModified) return;
    e.etag = r.etag;
    e.data.value = r.data;
    e.error.value = undefined;
  } catch (err) {
    e.error.value = err as Error;
  }
}

function startPolling(key: string, e: Entry) {
  if (e.timer) return;
  e.timer = setInterval(() => {
    // a frame on its sleep schedule (device/settings.ts) stops polling until it wakes
    if (!document.hidden && !asleep.value) void refresh(key);
  }, POLL_MS);
}

/** Every subscribed key, refreshed at once (the tab is back, or the frame woke up). */
function refreshSubscribed() {
  for (const [key, e] of cache) if (e.subs > 0) void refresh(key);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !asleep.value) refreshSubscribed();
});

// the connection is back: catch up at once instead of waiting for the next poll
let wasOnline = online.peek();
effect(() => {
  const now = online.value;
  if (!wasOnline && now) refreshSubscribed();
  wasOnline = now;
});

let wasAsleep = asleep.peek();
effect(() => {
  const sleeping = asleep.value;
  if (wasAsleep && !sleeping) refreshSubscribed();
  wasAsleep = sleeping;
});

export interface Query<T> {
  data: Signal<T | undefined>;
  error: Signal<Error | undefined>;
  loading: Signal<boolean>;
  refresh: () => Promise<void>;
}

/** Subscribes the component to `key`. Fetches on first use, then polls while mounted and visible. Pass `poll: false` to skip polling. */
export function useQuery<T>(key: string, opts: { fetcher?: () => Promise<T>; poll?: boolean } = {}): Query<T> {
  const fetcher = opts.fetcher
    ? async () => ({ data: await opts.fetcher!(), etag: null, notModified: false })
    : undefined;
  const e = entry<T>(key, fetcher);
  // First use: ask for the data now, while rendering, not after the paint (effects wait for a frame, and on a busy first
  // screen that is the cost of the whole render). refresh() shares the request already in flight.
  if (e.data.value === undefined && !e.inflight && !e.timer && !e.error.peek()) void refresh(key);
  useEffect(() => {
    e.subs++;
    if (e.data.value === undefined || !e.timer) void refresh(key);
    if (opts.poll !== false) startPolling(key, e as Entry);
    return () => {
      e.subs--;
      if (e.subs === 0 && e.timer) {
        clearInterval(e.timer);
        e.timer = null;
      }
    };
  }, [key]);
  return { data: e.data, error: e.error, loading: e.loading, refresh: () => refresh(key) };
}

/** Refreshes every cached query whose key starts with `prefix` (e.g. '/api/recipes': the list and each recipe). */
export function refreshPrefix(prefix: string): Promise<void> {
  const keys = [...cache.keys()].filter((k) => k.startsWith(prefix));
  return Promise.all(keys.map(refresh)).then(() => undefined);
}

/** Reads a cached value without subscribing. */
export const peek = <T>(key: string): T | undefined => cache.get(key)?.data.value as T | undefined;
/** Writes a value into the cache (e.g. after a server response that returns the new state). */
export function setData<T>(key: string, value: T) {
  const e = entry<T>(key);
  e.version++;
  e.data.value = value;
}

async function retrying<R>(fn: () => Promise<R>, tries = 3): Promise<R> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ApiError && err.retryable) || i >= tries - 1) throw err;
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
    }
  }
}

/**
 * Optimistic write. `optimistic` maps the current cached value of each key to its next value; the UI updates
 * immediately. If `request` fails (after retries for network/5xx), every touched key is rolled back and the
 * error is rethrown. On success the keys in `invalidate` (default: the optimistic keys) are refreshed.
 */
export async function mutate<R, T = unknown>(opts: {
  optimistic?: Record<string, (current: T | undefined) => T>;
  request: () => Promise<R>;
  invalidate?: string[];
  /** Runs once when the request has finally failed, just before the rollback, so a caller can keep what was typed on screen. */
  onFail?: (err: unknown) => void;
}): Promise<R> {
  const previous = new Map<string, T | undefined>();
  for (const [key, fn] of Object.entries(opts.optimistic ?? {})) {
    const e = entry<T>(key);
    previous.set(key, e.data.value);
    e.version++;
    e.data.value = fn(e.data.value);
  }
  try {
    const result = await trackWrite(() => retrying(opts.request));
    // The write is on the server now. A read that started before this was answered without it, so its answer is not
    // trusted: the refresh below sees the bump and fetches again.
    const keys = opts.invalidate ?? [...previous.keys()];
    for (const key of keys) {
      const e = cache.get(key);
      if (e) e.version++;
    }
    await Promise.all(keys.map(refresh));
    return result;
  } catch (err) {
    opts.onFail?.(err);
    for (const [key, value] of previous) {
      const e = entry<T>(key);
      e.version++;
      e.data.value = value;
    }
    throw err;
  }
}
