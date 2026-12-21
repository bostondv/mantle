import { describe, expect, it } from 'vitest';
import { env } from './helpers.ts';
import { OpenMeteoWeatherProvider } from '../src/providers/open-meteo.ts';

// Open-Meteo's forecast with timeformat=unixtime, for Toronto on Mon 2026-10-12 (EDT, UTC-4), stubbed over fetch.
const TZ = 'America/Toronto';
const MIDNIGHT = Date.parse('2026-10-12T00:00:00-04:00') / 1000;
const NOW = Date.parse('2026-10-12T15:20:00-04:00');
const HOUR_S = 3600;

interface Overrides {
  /** weather code for hour index h (0 = today 00:00) */
  code?: (h: number) => number;
  isDay?: (h: number) => number;
  precip?: (h: number) => number;
  dailyCodes?: number[];
}

function forecast(o: Overrides = {}) {
  const hours = Array.from({ length: 168 }, (_, h) => h);
  const isDay = (h: number) => o.isDay?.(h) ?? (h % 24 >= 6 && h % 24 < 20 ? 1 : 0);
  const days = Array.from({ length: 7 }, (_, d) => d);
  return {
    current: {
      time: NOW / 1000, interval: 900, is_day: 1, weather_code: 2, temperature_2m: 14, apparent_temperature: 12,
      relative_humidity_2m: 68, cloud_cover: 55, pressure_msl: 1008, wind_speed_10m: 18.4, wind_direction_10m: 240,
      wind_gusts_10m: 29.2, uv_index: 2.4,
    },
    hourly: {
      time: hours.map((h) => MIDNIGHT + h * HOUR_S),
      temperature_2m: hours.map(() => 14),
      precipitation_probability: hours.map((h) => o.precip?.(h) ?? (h >= 16 && h <= 19 ? 80 : 10)),
      weather_code: hours.map((h) => o.code?.(h) ?? (h >= 16 && h <= 19 ? 63 : 2)),
      wind_speed_10m: hours.map(() => 12),
      is_day: hours.map(isDay),
    },
    daily: {
      time: days.map((d) => MIDNIGHT + d * 24 * HOUR_S),
      weather_code: o.dailyCodes ?? [63, 3, 0, 0, 2, 63, 2],
      temperature_2m_max: days.map((d) => 17 - d),
      temperature_2m_min: days.map((d) => 8 - d),
      precipitation_probability_max: days.map(() => 90),
      precipitation_sum: days.map((d) => (d === 0 ? 4.23 : 0)),
      uv_index_max: days.map(() => 2.1),
      wind_speed_10m_max: days.map(() => 24),
      sunrise: days.map((d) => MIDNIGHT + d * 24 * HOUR_S + 7 * HOUR_S + 19 * 60),
      sunset: days.map((d) => MIDNIGHT + d * 24 * HOUR_S + 18 * HOUR_S + 12 * 60),
    },
  };
}

function stubFetch(payload: unknown, status = 200) {
  const calls: string[] = [];
  const fetch = async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const clock = (now: number) => ({ now: () => now, timezone: TZ, fixed: true });

describe('Open-Meteo weather provider', () => {
  it('maps current conditions, the hourly window and the rain window to WeatherResponse', async () => {
    const f = stubFetch(forecast());
    const provider = new OpenMeteoWeatherProvider({
      location: { name: 'Toronto', lat: 43.6532, lon: -79.3832 }, timezone: TZ, clock: clock(NOW), cache: env.CACHE, fetch: f.fetch,
    });
    const w = await provider.get();

    expect(w.location).toEqual({ name: 'Toronto', latitude: 43.6532, longitude: -79.3832, timezone: TZ });
    expect(w.source).toBe('Open-Meteo');
    expect(w.generated_at).toBe('2026-10-12T15:20:00-04:00');

    expect(w.current).toMatchObject({
      time: '2026-10-12T15:20:00-04:00', condition: 'partly', condition_text: 'Partly cloudy', is_day: true,
      temp_c: 14, feels_like_c: 12, humidity_pct: 68, wind_kmh: 18, wind_gust_kmh: 29, wind_dir_deg: 240,
      precip_pct: 10, pressure_hpa: 1008, uv_index: 2, uv_label: 'Low', cloud_cover_pct: 55,
    });

    expect(w.hourly).toHaveLength(24);
    expect(w.hourly[0]).toMatchObject({ time: '2026-10-12T15:00:00-04:00', condition: 'partly', precip_pct: 10 });
    expect(w.hourly[1]).toMatchObject({ time: '2026-10-12T16:00:00-04:00', condition: 'rain', precip_pct: 80, is_day: true });

    expect(w.summary.rain_window).toEqual({
      start: '2026-10-12T16:00:00-04:00', end: '2026-10-12T20:00:00-04:00', peak_precip_pct: 80,
    });
    expect(w.summary.headline).toBe('Rain from 4 PM');
    expect(w.summary.body).toBe('Up to 80% chance of rain from 4 PM to 8 PM.');

    expect(w.daily).toHaveLength(7);
    expect(w.daily[0]).toMatchObject({
      date: '2026-10-12', condition: 'rain', condition_text: 'Rain', high_c: 17, low_c: 8, precip_pct: 90, precip_mm: 4.2,
      uv_max: 2, wind_max_kmh: 24, sunrise: '2026-10-12T07:19:00-04:00', sunset: '2026-10-12T18:12:00-04:00',
    });
    expect(w.daily[1]?.date).toBe('2026-10-13');
    expect(w.daily[2]).toMatchObject({ date: '2026-10-14', condition: 'sun', condition_text: 'Clear' });
  });

  it('requests the coordinates, house zone and unixtime times, and caches the forecast for reuse', async () => {
    const lat = 44.5;
    const first = stubFetch(forecast());
    const cfg = { location: { name: 'Toronto', lat, lon: -79.3832 }, timezone: TZ, cache: env.CACHE };
    await new OpenMeteoWeatherProvider({ ...cfg, clock: clock(NOW), fetch: first.fetch }).get();

    const url = new URL(first.calls[0]);
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(url.searchParams.get('latitude')).toBe('44.5');
    expect(url.searchParams.get('longitude')).toBe('-79.3832');
    expect(url.searchParams.get('timezone')).toBe(TZ);
    expect(url.searchParams.get('timeformat')).toBe('unixtime');
    expect(url.searchParams.get('forecast_days')).toBe('7');
    expect(url.searchParams.get('current')).toContain('weather_code');

    // a later request (an hour on) is served from KV: no second fetch, and the hourly window moves with the clock
    const second = stubFetch(forecast());
    const later = Date.parse('2026-10-12T17:30:00-04:00');
    const w = await new OpenMeteoWeatherProvider({ ...cfg, clock: clock(later), fetch: second.fetch }).get();
    expect(second.calls).toHaveLength(0);
    expect(w.hourly[0]?.time).toBe('2026-10-12T17:00:00-04:00');
    expect(w.summary.headline).toBe('Rain until 8 PM');
    expect(w.summary.rain_window?.start).toBe('2026-10-12T17:00:00-04:00');
  });

  it('maps WMO codes to the app conditions, using night for clear skies after dark', async () => {
    const codes: Record<number, number> = { 20: 95, 21: 73, 22: 45, 23: 1, 0: 0 };
    const f = stubFetch(forecast({
      code: (h) => codes[h] ?? 2,
      isDay: (h) => (h === 23 || h === 0 ? 0 : 1),
    }));
    const w = await new OpenMeteoWeatherProvider({
      location: { name: 'Toronto', lat: 45.25, lon: -79.3832 }, timezone: TZ, clock: clock(Date.parse('2026-10-12T20:30:00-04:00')),
      cache: env.CACHE, fetch: f.fetch,
    }).get();
    expect(w.hourly.slice(0, 4).map((h) => h.condition)).toEqual(['storm', 'snow', 'fog', 'night']);
    expect(w.hourly[0]).toMatchObject({ time: '2026-10-12T20:00:00-04:00', condition: 'storm', is_day: true });
  });

  it('throws when Open-Meteo does not answer 200', async () => {
    const f = stubFetch({ error: true }, 503);
    const provider = new OpenMeteoWeatherProvider({
      location: { name: 'Toronto', lat: 46.1, lon: -79.3832 }, timezone: TZ, clock: clock(NOW), cache: env.CACHE, fetch: f.fetch,
    });
    await expect(provider.get()).rejects.toThrow('Open-Meteo failed: 503');
  });
});
