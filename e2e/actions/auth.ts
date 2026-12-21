import type { AdapterAction } from 'featuremap';

const headersFor = (ctx: { baseURL: string }) => {
  const origin = new URL(ctx.baseURL).origin;
  return { origin, headers: { origin, accept: 'application/json', 'content-type': 'application/json' } };
};
interface Device {
  id: string;
  kind: string;
  device_name: string;
  current: boolean;
  created_at: number;
}

/** App-specific actions and assertions for the `auth` area, used from feature data as { do: { name: 'auth.<name>', args, as } }. Names must start with "auth.". */
export const actions: Record<string, AdapterAction> = {
  /** Forgets this browser's session cookies: the next request is a signed-out visit. */
  'auth.signOut': async ({ page }) => {
    await page.context().clearCookies();
  },
  /** The six-digit code the open pairing page (/pair or /signin/device) shows, without its gap. */
  'auth.readCode': async ({ page }) => {
    const el = page.locator('#pair-code');
    await el.waitFor({ state: 'visible', timeout: 10_000 });
    const code = (await el.innerText()).replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) throw new Error(`pairing code "${code}" is not six digits`);
    return code;
  },
  /** Real time in ms (device sessions are stamped with it, not with the app's fixed clock). */
  'auth.now': () => Date.now(),
  /** Removes every device with this exact name (an undo for a frame a flow paired). */
  'auth.removeDevices': async ({ page, args, ctx }) => {
    const { origin, headers } = headersFor(ctx);
    const res = await page.context().request.fetch(`${origin}/api/devices`, { headers });
    const { devices } = (await res.json()) as { devices: Device[] };
    for (const d of devices.filter((x) => x.device_name === String(args.name) && !x.current)) {
      await page.context().request.fetch(`${origin}/api/devices/${d.id}`, { method: 'DELETE', headers, data: {} });
    }
  },
  /** Removes the phone sessions made after `since` (ms) other than this browser's: the device a flow signed in. */
  'auth.removePhonesSince': async ({ page, args, ctx }) => {
    const { origin, headers } = headersFor(ctx);
    const res = await page.context().request.fetch(`${origin}/api/devices`, { headers });
    const { devices } = (await res.json()) as { devices: Device[] };
    for (const d of devices.filter((x) => x.kind === 'phone' && !x.current && x.created_at >= Number(args.since))) {
      await page.context().request.fetch(`${origin}/api/devices/${d.id}`, { method: 'DELETE', headers, data: {} });
    }
  },
};
