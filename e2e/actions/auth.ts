import { createHash } from 'node:crypto';
import type { AdapterAction } from 'featuremap';

const headersFor = (ctx: { baseURL: string }) => {
  const origin = new URL(ctx.baseURL).origin;
  return { origin, headers: { origin, accept: 'application/json', 'content-type': 'application/json' } };
};
/** PKCE for the connect-app flows. The app "returns" to a file this server has, so the browser stays on it. */
const VERIFIER = 'e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz';
const returnTo = (baseURL: string) => `${new URL(baseURL).origin}/robots.txt`;

interface Device {
  id: string;
  kind: string;
  device_name: string;
  current: boolean;
  created_at: number;
}

/** App-specific actions and assertions for the `auth` area, used from feature data as { do: { name: 'auth.<name>', args, as } }. Names must start with "auth.". */
export const actions: Record<string, AdapterAction> = {
  /** Registers an app called `name` and opens the consent page it would send this browser to. */
  'auth.openConsent': async ({ page, args, ctx }) => {
    const { origin, headers } = headersFor(ctx);
    const redirect = returnTo(ctx.baseURL);
    const res = await page.context().request.fetch(`${origin}/oauth/register`, { method: 'POST', headers, data: { client_name: String(args.name), redirect_uris: [redirect] } });
    const { client_id } = (await res.json()) as { client_id: string };
    const query = new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri: redirect,
      code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
      code_challenge_method: 'S256',
      state: client_id,
    });
    await page.goto(`${origin}/oauth/authorize?${query}`);
  },
  /** What the app does next: exchanges the code in the address it was sent back to. */
  'auth.finishConsent': async ({ page, ctx }) => {
    const { origin, headers } = headersFor(ctx);
    await page.waitForURL(/[?&]code=/, { timeout: 10_000 });
    const back = new URL(page.url()).searchParams;
    const res = await page.context().request.fetch(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { origin: headers.origin },
      form: { grant_type: 'authorization_code', code: back.get('code')!, client_id: back.get('state')!, redirect_uri: returnTo(ctx.baseURL), code_verifier: VERIFIER },
    });
    if (!res.ok()) throw new Error(`token exchange failed: ${res.status()}`);
  },
  /** The browser was sent back to the app with a refusal. */
  'auth.expectDenied': async ({ page }) => {
    await page.waitForURL(/[?&]error=access_denied/, { timeout: 10_000 });
  },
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
