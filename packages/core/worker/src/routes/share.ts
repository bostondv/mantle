import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import type { AppEnv } from '../env.ts';
import { hourlyCap } from '../lib/ratelimit.ts';
import { MAX_FILE_BYTES } from './import.ts';
import { putShare } from '../meals/share.ts';

/** Shares an hour per household, as production has it (hourlyCap scales it up in ENV=local). */
export const SHARE_PER_HOUSEHOLD_HOUR = 30;
const HOUR = 3_600_000;

/**
 * POST /recipes/share-target: the PWA Web Share Target (manifest share_target, multipart/form-data with title, text, url
 * and one file). It sits behind the auth gate like every page, and is outside /api because the OS posts it: there is
 * no JSON body and no same-origin Origin header, so the /api CSRF rule cannot apply. What stands in for it:
 *  - it only parks the payload (KV, ten minutes, tied to the signed-in member) and answers 303 to /recipes/add?shared=<id>;
 *    nothing is imported, fetched or saved here, so a forged post can at worst park junk for the visitor's own session;
 *  - a post that the browser marks cross-site or same-site (Sec-Fetch-Site) or that carries a foreign Origin is refused;
 *    the OS-initiated share has Sec-Fetch-Site: none (or no such header) and no Origin;
 *  - the session cookie is SameSite=Lax, so a cross-site form post has no session and the gate refuses it first.
 */
export const shareRoutes = new Hono<AppEnv>();

const field = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

shareRoutes.post('/recipes/share-target', bodyLimit({ maxSize: MAX_FILE_BYTES + 1024 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }), async (c) => {
  const site = c.req.header('sec-fetch-site');
  const origin = c.req.header('origin');
  if ((site && site !== 'none' && site !== 'same-origin') || (origin && origin !== 'null' && origin !== new URL(c.req.url).origin)) {
    return c.json({ error: 'bad_origin' }, 403);
  }
  const by = c.var.session?.member_id;
  if (!by) return c.json({ error: 'forbidden' }, 403);
  if (!(await c.var.lobby.hit(`share:household:${c.var.householdId}`, hourlyCap(c.env, SHARE_PER_HOUSEHOLD_HOUR), HOUR, Date.now()))) {
    return c.json({ error: 'rate_limited' }, 429);
  }
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.redirect('/recipes/import', 303);
  const picked = form.getAll('files').find((f): f is File => f instanceof File && f.size > 0);
  let file = null;
  if (picked && picked.size <= MAX_FILE_BYTES) file = { name: picked.name, type: picked.type, bytes: new Uint8Array(await picked.arrayBuffer()) };
  const share = { title: field(form.get('title'), 500), text: field(form.get('text'), 20000), url: field(form.get('url'), 2000), file };
  if (!share.file && !share.text && !share.url && !share.title) return c.redirect('/recipes/import', 303);
  const id = await putShare(c.env, by, share);
  return c.redirect(`/recipes/import?inbox=${id}`, 303);
});
