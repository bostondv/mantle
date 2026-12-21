import type { AdapterAction } from 'featuremap';

/** A 2x2 opaque PNG (the Worker only checks the PNG signature and the size limits). */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP438AARAwQCgAt7gX9iz9uhAAAAABJRU5ErkJggg==', 'base64');

const headersFor = (ctx: { baseURL: string }) => {
  const origin = new URL(ctx.baseURL).origin;
  return { origin, headers: { origin, accept: 'application/json', 'content-type': 'application/json' } };
};

/** App-specific actions and assertions for the `draw` area, used from feature data as { do: { name: 'draw.<name>', args, as } }. Names must start with "draw.". */
export const actions: Record<string, AdapterAction> = {
  /** Saves a tiny drawing through the API (a drawing cannot be made with JSON) and returns its id. */
  'draw.seed': async ({ page, ctx }) => {
    const { origin } = headersFor(ctx);
    const res = await page.context().request.fetch(`${origin}/api/drawings`, {
      method: 'POST',
      headers: { origin, accept: 'application/json' },
      multipart: { image: { name: 'drawing.png', mimeType: 'image/png', buffer: PNG }, thumb: { name: 'thumb.png', mimeType: 'image/png', buffer: PNG }, width: '2', height: '2' },
    });
    if (!res.ok()) throw new Error(`POST /api/drawings answered ${res.status()}`);
    return ((await res.json()) as { drawing: { id: string } }).drawing.id;
  },
  /** The ids of every drawing now, comma separated (pair it with draw.removeSince to undo drawings a flow made on the screen). */
  'draw.snapshot': async ({ page, ctx }) => {
    const { origin, headers } = headersFor(ctx);
    const res = await page.context().request.fetch(`${origin}/api/drawings`, { headers });
    return ((await res.json()) as { drawings: Array<{ id: string }> }).drawings.map((d) => d.id).join(',');
  },
  /** Deletes every drawing that is not in the snapshot `before`. */
  'draw.removeSince': async ({ page, args, ctx }) => {
    const { origin, headers } = headersFor(ctx);
    const before = new Set(String(args.before ?? '').split(',').filter(Boolean));
    const res = await page.context().request.fetch(`${origin}/api/drawings`, { headers });
    for (const d of ((await res.json()) as { drawings: Array<{ id: string }> }).drawings.filter((x) => !before.has(x.id))) {
      await page.context().request.fetch(`${origin}/api/drawings/${d.id}`, { method: 'DELETE', headers, data: {} });
    }
  },
};
