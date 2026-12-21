import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { GeocodeResult } from '@fd/shared';
import type { AppEnv } from '../env.ts';

/**
 * Address search for the weather place in Settings, through OpenStreetMap Nominatim (no key). Results are cached in
 * KV for 30 days per normalised query, which also keeps us inside Nominatim's usage policy (one request a second).
 *  - GET /api/geocode?q=   (at least 3 characters; GeocodeResult[], best match first; an empty array when nothing matches)
 */
export const geocodeRoutes = new Hono<AppEnv>();

const API = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'family-dashboard/1.0 (private household app)';
const TIMEOUT_MS = 5_000;
const CACHE_S = 30 * 86_400;
const LIMIT = 5;

const queryParams = z.object({ q: z.string().trim().min(3, 'type at least 3 characters').max(120) });

/** The parts of a Nominatim `jsonv2` hit that we read. lat and lon arrive as strings. */
const hit = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  display_name: z.string(),
});

/** The first three comma parts of the display name, at most 80 characters (the location name limit in PATCH /api/household). */
const shortName = (display: string) => display.split(',').slice(0, 3).map((p) => p.trim()).join(', ').slice(0, 80);

const badRequest = (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error?.issues[0]?.message ?? 'invalid' }, 400);
};

/** GET /api/geocode?q=: the cache key is the query lower-cased with its spaces collapsed. */
geocodeRoutes.get('/', zValidator('query', queryParams, badRequest), async (c) => {
  const { q } = c.req.valid('query');
  const key = `geocode:${q.toLowerCase().replace(/\s+/g, ' ')}`;
  const cached = await c.env.SHARED_CACHE.get<GeocodeResult[]>(key, 'json');
  if (cached) return c.json(cached);

  let rows: unknown;
  try {
    const url = `${API}?${new URLSearchParams({ format: 'jsonv2', limit: String(LIMIT), addressdetails: '0', q })}`;
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    rows = await res.json();
  } catch (err) {
    console.error('[geocode] failed:', err instanceof Error ? err.name : 'unknown');
    return c.json({ error: 'geocode_unavailable', message: 'The address search did not answer. Try again.' }, 502);
  }

  const parsed = z.array(hit).safeParse(rows);
  if (!parsed.success) {
    console.error('[geocode] failed: unexpected response');
    return c.json({ error: 'geocode_unavailable', message: 'The address search did not answer. Try again.' }, 502);
  }
  const body: GeocodeResult[] = parsed.data.map((h) => ({ name: shortName(h.display_name), lat: h.lat, lon: h.lon }));
  await c.env.SHARED_CACHE.put(key, JSON.stringify(body), { expirationTtl: CACHE_S });
  return c.json(body);
});
