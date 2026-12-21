import { Hono } from 'hono';
import { etag } from 'hono/etag';
import type { WeatherResponse } from '@fd/shared';
import type { AppEnv } from '../env.ts';

/**
 * Weather (plan section 6), through WeatherProvider (mock: fixtures/weather.json).
 *  - GET /api/weather  (WeatherResponse; etag; cached privately for 5 minutes)
 */
export const weatherRoutes = new Hono<AppEnv>();

weatherRoutes.get('/', etag(), async (c) => {
  c.header('cache-control', 'private, max-age=300');
  const body: WeatherResponse = await c.var.providers.weather.get();
  return c.json(body);
});
