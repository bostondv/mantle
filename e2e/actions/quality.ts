import type { AdapterAction } from 'featuremap';

/** Helpers for the quality flows (e2e/features/perf.ts): clean up what a flow created, and a few in-page probes. Names start with "quality.". */
const origin = (ctxBase: string) => new URL(ctxBase).origin;
const call = async (page: import('@playwright/test').Page, base: string, method: string, path: string, data?: unknown) => {
  const o = origin(base);
  const res = await page.context().request.fetch(`${o}${path}`, { method, headers: { origin: o, accept: 'application/json', 'content-type': 'application/json' }, data: method === 'GET' ? undefined : (data ?? {}) });
  const text = await res.text();
  return { ok: res.ok(), status: res.status(), json: text ? (JSON.parse(text) as unknown) : undefined };
};

export const actions: Record<string, AdapterAction> = {
  /** deletes the items of a list whose title starts with `prefix` (args: list, prefix) */
  'quality.deleteListItems': async ({ page, args, ctx }) => {
    const { json } = await call(page, ctx.baseURL, 'GET', `/api/lists/${args.list}`);
    for (const i of ((json as { items?: Array<{ id: string; title: string }> })?.items ?? []).filter((x) => x.title.startsWith(String(args.prefix)))) await call(page, ctx.baseURL, 'DELETE', `/api/lists/${args.list}/items/${encodeURIComponent(i.id)}`);
  },
  /** deletes calendar events (this week) whose title is `title` */
  'quality.deleteEvents': async ({ page, args, ctx }) => {
    const { json } = await call(page, ctx.baseURL, 'GET', '/api/calendar/events?from=2026-10-12&to=2026-10-18');
    for (const e of ((json as { events?: Array<{ id: string; title: string }> })?.events ?? []).filter((x) => x.title === args.title)) await call(page, ctx.baseURL, 'DELETE', `/api/calendar/events/${encodeURIComponent(e.id)}?scope=all`);
  },
  /** deletes recipes whose title starts with `prefix` */
  'quality.deleteRecipes': async ({ page, args, ctx }) => {
    const { json } = await call(page, ctx.baseURL, 'GET', '/api/recipes');
    for (const r of ((json as { recipes?: Array<{ id: string; title: string }> })?.recipes ?? []).filter((x) => x.title.startsWith(String(args.prefix)))) await call(page, ctx.baseURL, 'DELETE', `/api/recipes/${r.id}`);
  },
  /** the service worker has cached the shell and every app file this page loaded (assertion; polls up to 15 s) */
  'quality.assertShellCached': async ({ page }) => {
    const end = Date.now() + 15_000;
    for (;;) {
      const ok = await page.evaluate(async () => {
        if (!(await caches.match('/__shell'))) return false;
        const loaded = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /\/assets\/|\/fonts\//.test(u));
        return (await Promise.all(loaded.map((u) => caches.match(u)))).every(Boolean);
      });
      if (ok) return;
      if (Date.now() > end) throw new Error('the service worker did not cache the shell');
      await page.waitForTimeout(250);
    }
  },
  /** a marker that survives until the page reloads */
  'quality.markAlive': async ({ page }) => void (await page.evaluate(() => ((window as unknown as { __alive: number }).__alive = 1))),
  /** assertion: the marker is gone (the page reloaded itself) */
  'quality.assertReloaded': async ({ page }) => {
    const alive = await page.evaluate(() => (window as unknown as { __alive?: number }).__alive).catch(() => undefined);
    if (alive !== undefined) throw new Error('the page did not reload');
  },
  /** assertion: the open sheet's save button is not "frozen" (disabled with no sign of work) */
  'quality.assertSaveNotFrozen': async ({ page }) => {
    const frozen = await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('dialog[open] footer button')).find((x) => /save/i.test(x.textContent || ''));
      return !!b && (b as HTMLButtonElement).disabled && !b.querySelector('.fd-spinner') && b.getAttribute('aria-busy') !== 'true' && !/saving/i.test(b.textContent || '');
    });
    if (frozen) throw new Error('the save button is disabled with no spinner, busy flag or label change');
  },
};
