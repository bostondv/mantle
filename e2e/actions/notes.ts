import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `notes` area, used from feature data as { do: { name: 'notes.<name>', args, as } }. Names must start with "notes.". */
export const actions: Record<string, AdapterAction> = {
  /** Archives every note with one of these titles (an undo for notes a flow made on the screen, whose id it never learns). */
  'notes.removeTitled': async ({ page, args, ctx }) => {
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    const titles = [args.titles].flat().map(String);
    const list = await page.context().request.fetch(`${origin}/api/notes`, { headers });
    const { notes } = (await list.json()) as { notes: Array<{ id: string; title: string }> };
    for (const n of notes.filter((x) => titles.includes(x.title))) {
      await page.context().request.fetch(`${origin}/api/notes/${encodeURIComponent(n.id)}`, { method: 'DELETE', headers, data: {} });
    }
  },
};
