import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { renderSVG } from 'uqr';
import { recipes } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';

export const qrRoutes = new Hono<AppEnv>();

/**
 * GET /api/qr?text=...  returns an SVG QR code.
 * GET /api/qr?recipe=ID  the QR of that recipe's original page (its source_url, looked up here, so no outside URL is ever
 *                       taken from the query string). 404 when the recipe has no source.
 * `text` must be a same-origin URL (or a bare same-origin path like /pair?code=123456) or a short code of
 * 4..16 letters/digits. Anything else is refused so the endpoint can't be used to make QR codes for other sites.
 * Used for: pairing (/pair?code=...), draft hand-off to a phone (/drafts/:id), "Open original" on the frame.
 * (The recipe "Open original" QR points at an external source URL; the recipes agent adds `?for=source&recipe=ID`
 * which the Worker resolves server-side, so this endpoint never needs to accept arbitrary URLs.)
 */
const svgOf = (text: string) => renderSVG(text, { border: 2, ecc: 'M' });
const SVG_HEADERS = { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'private, max-age=3600' };

qrRoutes.get('/', async (c) => {
  const recipeId = c.req.query('recipe');
  if (recipeId) {
    const [r] = await c.var.db.select({ url: recipes.source_url }).from(recipes).where(eq(recipes.id, recipeId)).limit(1);
    if (!r?.url || !/^https?:\/\//i.test(r.url)) return c.json({ error: 'not_found' }, 404);
    return c.body(svgOf(r.url), 200, SVG_HEADERS);
  }
  const text = c.req.query('text') ?? '';
  if (!text || text.length > 300) return c.json({ error: 'bad_text' }, 400);
  const origin = new URL(c.req.url).origin;
  let ok = /^[A-Za-z0-9]{4,16}$/.test(text);
  if (!ok) {
    try {
      ok = new URL(text, origin).origin === origin;
    } catch {
      ok = false;
    }
  }
  if (!ok) return c.json({ error: 'text_not_allowed' }, 400);
  const full = text.startsWith('/') ? origin + text : text;
  return c.body(svgOf(full), 200, SVG_HEADERS);
});
