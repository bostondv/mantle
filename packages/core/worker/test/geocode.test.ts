import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GeocodeResult } from '@fd/shared';
import { anonRequest, env, signedInRequest } from './helpers.ts';

/** Two hits in Nominatim's jsonv2 shape: lat and lon as strings, a long display name. */
const HITS = [
  { place_id: 1, lat: '43.6534817', lon: '-79.3839347', display_name: 'Toronto, Old Toronto, Toronto, Ontario, Canada' },
  { place_id: 2, lat: '44.2', lon: '-78.1', display_name: 'Toronto Road, Bowmanville, Clarington, Durham Region, Ontario, Canada' },
];

function stubNominatim(body: unknown = HITS, status = 200) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );
}

afterEach(() => vi.restoreAllMocks());

describe('GET /api/geocode', () => {
  it('needs a session', async () => {
    const spy = stubNominatim();
    expect((await anonRequest('/api/geocode?q=toronto')).status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses a query under three characters, or none, without asking Nominatim', async () => {
    const as = await signedInRequest('morgan');
    const spy = stubNominatim();
    for (const path of ['/api/geocode?q=to', '/api/geocode?q=%20%20', '/api/geocode']) {
      const res = await as.get(path);
      expect(res.status, path).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_request' });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('asks Nominatim with the agreed parameters and a user agent that names no one', async () => {
    const as = await signedInRequest('morgan');
    const spy = stubNominatim();
    await as.get('/api/geocode?q=Kingston%20Ontario');
    expect(spy).toHaveBeenCalledTimes(1);
    const [input, init] = spy.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search');
    expect(url.searchParams.get('format')).toBe('jsonv2');
    expect(url.searchParams.get('limit')).toBe('5');
    expect(url.searchParams.get('addressdetails')).toBe('0');
    expect(url.searchParams.get('q')).toBe('Kingston Ontario');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['user-agent']).toBe('family-dashboard/1.0 (private household app)');
    expect(headers['user-agent']).not.toContain('@');
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('gives the first three parts of each display name, with coordinates as numbers', async () => {
    const as = await signedInRequest('morgan');
    stubNominatim();
    const res = await as.get('/api/geocode?q=toronto%20north');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual<GeocodeResult[]>([
      { name: 'Toronto, Old Toronto, Toronto', lat: 43.6534817, lon: -79.3839347 },
      { name: 'Toronto Road, Bowmanville, Clarington', lat: 44.2, lon: -78.1 },
    ]);
  });

  it('caches per normalised query, so the same search in other spacing or case does not ask again', async () => {
    const as = await signedInRequest('morgan');
    const spy = stubNominatim();
    const first = await as.json<GeocodeResult[]>(await as.get('/api/geocode?q=%20%20Halifax%20%20Nova%20Scotia%20'));
    const second = await as.json<GeocodeResult[]>(await as.get('/api/geocode?q=halifax%20nova%20scotia'));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(await env.SHARED_CACHE.get('geocode:halifax nova scotia', 'json')).toEqual(first);
  });

  it('answers an empty array when nothing matches, and caches it', async () => {
    const as = await signedInRequest('morgan');
    const spy = stubNominatim([]);
    expect(await as.json<GeocodeResult[]>(await as.get('/api/geocode?q=zzzz%20nowhere'))).toEqual([]);
    expect(await as.json<GeocodeResult[]>(await as.get('/api/geocode?q=zzzz%20nowhere'))).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('answers 502 when Nominatim errors, and caches nothing', async () => {
    const as = await signedInRequest('morgan');
    stubNominatim([], 503);
    const res = await as.get('/api/geocode?q=broken%20lookup');
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'geocode_unavailable' });
    expect(await env.SHARED_CACHE.get('geocode:broken lookup')).toBeNull();
  });

  it('answers 502 when the request fails or times out', async () => {
    const as = await signedInRequest('morgan');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    const res = await as.get('/api/geocode?q=slow%20lookup');
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'geocode_unavailable' });
  });

  it('answers 502 for a body that is not a list of places', async () => {
    const as = await signedInRequest('morgan');
    stubNominatim({ error: 'Unable to geocode' });
    expect((await as.get('/api/geocode?q=odd%20body')).status).toBe(502);
  });
});
