import { readFile } from 'node:fs/promises';
import type { AdapterAction } from 'featuremap';

/** App-specific actions and assertions for the `settings` area, used from feature data as { do: { name: 'settings.<name>', args, as } }. Names must start with "settings.". */
export const actions: Record<string, AdapterAction> = {
  /** Unlinks the signed-in adult from a list's Google Tasks sync if they have one (a list that is not synced answers 404). */
  'settings.unlinkListSync': async ({ page, args, ctx }) => {
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    const res = await page.context().request.fetch(`${origin}/api/lists/${encodeURIComponent(String(args.list))}/syncs/me`, { method: 'DELETE', headers, data: {} });
    if (res.status() !== 204 && res.status() !== 404) throw new Error(`DELETE sync of ${String(args.list)} answered ${res.status()}`);
  },
  /** Archives every household member with this exact name (an undo for a person a flow added on the screen, whose id it never learns). */
  'settings.archiveMembers': async ({ page, args, ctx }) => {
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    const res = await page.context().request.fetch(`${origin}/api/household`, { headers });
    const { members } = (await res.json()) as { members: Array<{ id: string; name: string }> };
    for (const m of members.filter((x) => x.name === String(args.name))) {
      await page.context().request.fetch(`${origin}/api/household/members/${encodeURIComponent(m.id)}`, { method: 'DELETE', headers, data: {} });
    }
  },
  /** Removes every subscribed calendar link with this exact name (an undo for a link a flow added). */
  'settings.removeLinks': async ({ page, args, ctx }) => {
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    const res = await page.context().request.fetch(`${origin}/api/calendar/subscriptions`, { headers });
    const { subscriptions } = (await res.json()) as { subscriptions: Array<{ id: string; name: string }> };
    for (const s of subscriptions.filter((x) => x.name === String(args.name))) {
      await page.context().request.fetch(`${origin}/api/calendar/subscriptions/${encodeURIComponent(s.id)}`, { method: 'DELETE', headers, data: {} });
    }
  },
  /**
   * The address of a calendar fixture (/api/test/ics/<name>.ics), as a link a person would paste. The local subscription mock is
   * keyed to PUBLIC_ORIGIN (http://localhost:5173 in env.local) and the worker fetches the link over HTTP, so the fixture is on that
   * origin, not on the e2e port. Nothing serving 5173 means the add reports the link as unreachable.
   */
  'settings.fixtureLink': async ({ args }) => `http://localhost:5173/api/test/ics/${String(args.name)}.ics`,
  /** Revokes every pending invitation for a new adult with this name (an undo for an invitation a flow made). */
  'settings.revokeInvites': async ({ page, args, ctx }) => {
    const origin = new URL(ctx.baseURL).origin;
    const headers = { origin, accept: 'application/json', 'content-type': 'application/json' };
    const res = await page.context().request.fetch(`${origin}/api/household/invites`, { headers });
    const { invites } = (await res.json()) as { invites: Array<{ id: string; name: string | null }> };
    for (const inv of invites.filter((x) => x.name === String(args.name))) {
      await page.context().request.fetch(`${origin}/api/household/invites/${encodeURIComponent(inv.id)}`, { method: 'DELETE', headers, data: {} });
    }
  },
  /**
   * Export everything: clicks the button and checks the file it downloads (its name, and the tables a backup keeps). Returns the
   * file name. The file holds emails, so it is deleted once read.
   */
  'settings.exportHousehold': async ({ page }) => {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export everything', exact: true }).click();
    const file = await download;
    const name = file.suggestedFilename();
    if (!/^mantle-export-\d{4}-\d{2}-\d{2}\.json$/.test(name)) throw new Error(`export is named ${name}`);
    const body = JSON.parse(await readFile((await file.path())!, 'utf8')) as { exported_at?: string; tables?: Record<string, unknown[]> };
    if (!body.exported_at || !Array.isArray(body.tables?.members)) throw new Error('export has no members table');
    await file.delete();
    return name;
  },
};
