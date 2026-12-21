import { describe, expect, it } from 'vitest';
import type { WeatherResponse } from '@fd/shared';
import { signedInRequest } from './helpers.ts';

describe('weather', () => {
  it('GET /api/weather serves the forecast with an etag and a short private cache', async () => {
    const as = await signedInRequest();
    const res = await as.get('/api/weather');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(res.headers.get('etag')).toBeTruthy();
    const body = await as.json<WeatherResponse>(res);
    expect(body.location).toMatchObject({ name: 'Toronto', timezone: 'America/Toronto' });
    expect(body.current.condition).toBe('partly');
    expect(body.daily).toHaveLength(7);
    expect(body.daily[0]!.date).toBe('2026-10-12');
    expect(body.hourly).toHaveLength(24);
  });

  it('answers 304 to a matching If-None-Match', async () => {
    const as = await signedInRequest();
    const etag = (await as.get('/api/weather')).headers.get('etag')!;
    const res = await as.get('/api/weather', { headers: { 'if-none-match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(etag);
  });
});
