import type {
  HouseholdConfig, WeatherCondition, WeatherCurrent, WeatherDay, WeatherHour, WeatherResponse,
} from '@fd/shared';
import type { Clock, WeatherProvider } from './types.ts';

/**
 * Open-Meteo (WEATHER_PROVIDER=open-meteo): free forecast API, no key. The raw forecast is cached in KV for 15 minutes;
 * the WeatherResponse is built on each request, so "now", the next 24 hours and the rain window follow the clock.
 * Requests use timeformat=unixtime (instants), and every time is written out with the house zone's offset.
 */

const API = 'https://api.open-meteo.com/v1/forecast';
const CACHE_SECONDS = 15 * 60;
const HOUR = 3_600_000;
const CURRENT = [
  'temperature_2m', 'relative_humidity_2m', 'apparent_temperature', 'is_day', 'weather_code', 'cloud_cover',
  'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index',
];
const HOURLY = ['temperature_2m', 'precipitation_probability', 'weather_code', 'wind_speed_10m', 'is_day'];
const DAILY = [
  'weather_code', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max', 'precipitation_sum',
  'uv_index_max', 'wind_speed_10m_max', 'sunrise', 'sunset',
];

/** The parts of the Open-Meteo forecast we read. Times are seconds since the epoch. */
interface Forecast {
  current: {
    time: number; is_day: number; weather_code: number; temperature_2m: number; apparent_temperature: number;
    relative_humidity_2m: number; cloud_cover: number; pressure_msl: number; wind_speed_10m: number;
    wind_direction_10m: number; wind_gusts_10m: number; uv_index: number;
  };
  hourly: {
    time: number[]; temperature_2m: number[]; precipitation_probability: (number | null)[]; weather_code: number[];
    wind_speed_10m: number[]; is_day: number[];
  };
  daily: {
    time: number[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[];
    precipitation_probability_max: (number | null)[]; precipitation_sum: number[]; uv_index_max: (number | null)[];
    wind_speed_10m_max: number[]; sunrise: number[]; sunset: number[];
  };
}

/** WMO weather codes (Open-Meteo `weather_code`) to the app's condition and a short text. */
const WMO: Partial<Record<number, [WeatherCondition, string]>> = {
  2: ['partly', 'Partly cloudy'],
  3: ['cloud', 'Overcast'],
  45: ['fog', 'Fog'],
  48: ['fog', 'Freezing fog'],
  51: ['rain', 'Light drizzle'],
  53: ['rain', 'Drizzle'],
  55: ['rain', 'Heavy drizzle'],
  56: ['rain', 'Freezing drizzle'],
  57: ['rain', 'Freezing drizzle'],
  61: ['rain', 'Light rain'],
  63: ['rain', 'Rain'],
  65: ['rain', 'Heavy rain'],
  66: ['rain', 'Freezing rain'],
  67: ['rain', 'Freezing rain'],
  71: ['snow', 'Light snow'],
  73: ['snow', 'Snow'],
  75: ['snow', 'Heavy snow'],
  77: ['snow', 'Snow grains'],
  80: ['rain', 'Rain showers'],
  81: ['rain', 'Rain showers'],
  82: ['rain', 'Heavy rain showers'],
  85: ['snow', 'Snow showers'],
  86: ['snow', 'Heavy snow showers'],
  95: ['storm', 'Thunderstorm'],
  96: ['storm', 'Thunderstorm with hail'],
  99: ['storm', 'Thunderstorm with hail'],
};

function sky(code: number, isDay: boolean): { condition: WeatherCondition; text: string } {
  if (code <= 1) return { condition: isDay ? 'sun' : 'night', text: code === 0 ? 'Clear' : 'Mainly clear' };
  const hit = WMO[code];
  return hit ? { condition: hit[0], text: hit[1] } : { condition: 'cloud', text: 'Cloudy' };
}

/** WHO UV index bands. */
function uvLabel(uv: number): WeatherCurrent['uv_label'] {
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very high';
  return 'Extreme';
}

const pad = (n: number) => String(n).padStart(2, '0');

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

/** Formatter for local date and time parts in a zone (built once per zone: every response formats ~200 instants). */
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = zoneFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    });
    zoneFormats.set(tz, f);
  }
  return f;
}

/** An instant as local ISO time with the zone's offset at that instant, e.g. 2026-10-12T15:20:00-04:00. */
function iso(ms: number, tz: string): string {
  const parts = zoneFormat(tz).formatToParts(ms);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  const offset = Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000);
  const abs = Math.abs(offset);
  return `${n('year')}-${pad(n('month'))}-${pad(n('day'))}T${pad(n('hour'))}:${pad(n('minute'))}:${pad(n('second'))}`
    + `${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** "4 PM" for an instant in the house zone. */
const hourLabel = (ms: number, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: true }).format(ms);

function toResponse(f: Forecast, now: number, location: HouseholdConfig['location'], tz: string): WeatherResponse {
  // index 0 = the hour containing now
  const first = Math.max(0, f.hourly.time.findIndex((t) => t * 1000 + HOUR > now));
  const hourly: WeatherHour[] = f.hourly.time.slice(first, first + 24).map((t, k) => {
    const i = first + k;
    const isDay = f.hourly.is_day[i] === 1;
    return {
      time: iso(t * 1000, tz),
      condition: sky(f.hourly.weather_code[i], isDay).condition,
      temp_c: Math.round(f.hourly.temperature_2m[i]),
      precip_pct: Math.round(f.hourly.precipitation_probability[i] ?? 0),
      wind_kmh: Math.round(f.hourly.wind_speed_10m[i]),
      is_day: isDay,
    };
  });

  const c = f.current;
  const currentDay = c.is_day === 1;
  const currentSky = sky(c.weather_code, currentDay);
  const current: WeatherCurrent = {
    time: iso(c.time * 1000, tz),
    condition: currentSky.condition,
    condition_text: currentSky.text,
    is_day: currentDay,
    temp_c: Math.round(c.temperature_2m),
    feels_like_c: Math.round(c.apparent_temperature),
    humidity_pct: Math.round(c.relative_humidity_2m),
    wind_kmh: Math.round(c.wind_speed_10m),
    wind_gust_kmh: Math.round(c.wind_gusts_10m),
    wind_dir_deg: Math.round(c.wind_direction_10m),
    precip_pct: hourly[0]?.precip_pct ?? 0,
    pressure_hpa: Math.round(c.pressure_msl),
    uv_index: Math.round(c.uv_index),
    uv_label: uvLabel(c.uv_index),
    cloud_cover_pct: Math.round(c.cloud_cover),
  };

  const daily: WeatherDay[] = f.daily.time.map((t, i) => {
    const s = sky(f.daily.weather_code[i], true);
    return {
      date: iso(t * 1000, tz).slice(0, 10),
      condition: s.condition,
      condition_text: s.text,
      high_c: Math.round(f.daily.temperature_2m_max[i]),
      low_c: Math.round(f.daily.temperature_2m_min[i]),
      precip_pct: Math.round(f.daily.precipitation_probability_max[i] ?? 0),
      precip_mm: Math.round(f.daily.precipitation_sum[i] * 10) / 10,
      uv_max: Math.round(f.daily.uv_index_max[i] ?? 0),
      wind_max_kmh: Math.round(f.daily.wind_speed_10m_max[i]),
      sunrise: iso(f.daily.sunrise[i] * 1000, tz),
      sunset: iso(f.daily.sunset[i] * 1000, tz),
    };
  });

  // rain window: the first run of hours in the next 24 with at least a 50% chance of precipitation
  const wet = (h: WeatherHour) => h.precip_pct >= 50;
  const startIdx = hourly.findIndex(wet);
  let rain: WeatherResponse['summary']['rain_window'] = null;
  let headline = current.condition_text;
  let body = `High ${daily[0]?.high_c ?? current.temp_c}°, low ${daily[0]?.low_c ?? current.temp_c}°.`;
  if (startIdx >= 0) {
    let endIdx = startIdx;
    while (endIdx + 1 < hourly.length && wet(hourly[endIdx + 1])) endIdx++;
    const startMs = f.hourly.time[first + startIdx] * 1000;
    const endMs = f.hourly.time[first + endIdx] * 1000 + HOUR;
    const peak = Math.max(...hourly.slice(startIdx, endIdx + 1).map((h) => h.precip_pct));
    rain = { start: iso(startMs, tz), end: iso(endMs, tz), peak_precip_pct: peak };
    headline = startIdx === 0 ? `Rain until ${hourLabel(endMs, tz)}` : `Rain from ${hourLabel(startMs, tz)}`;
    body = `Up to ${peak}% chance of rain from ${hourLabel(startMs, tz)} to ${hourLabel(endMs, tz)}.`;
  }

  return {
    location: { name: location.name, latitude: location.lat, longitude: location.lon, timezone: tz },
    source: 'Open-Meteo',
    generated_at: iso(now, tz),
    current,
    summary: { headline, body, rain_window: rain },
    hourly,
    daily,
  };
}

export interface OpenMeteoOptions {
  location: HouseholdConfig['location'];
  timezone: string;
  clock: Clock;
  /** KV namespace (CACHE) for the raw forecast */
  cache: KVNamespace;
  /** tests stub the network here */
  fetch?: typeof fetch;
}

export class OpenMeteoWeatherProvider implements WeatherProvider {
  constructor(private cfg: OpenMeteoOptions) {}

  async get(): Promise<WeatherResponse> {
    const { location, timezone } = this.cfg;
    return toResponse(await this.forecast(), this.cfg.clock.now(), location, timezone);
  }

  /** The raw forecast: from KV while cached, else from Open-Meteo. */
  private async forecast(): Promise<Forecast> {
    const { location, timezone, cache } = this.cfg;
    const key = `weather:open-meteo:${location.lat},${location.lon},${timezone}`;
    const cached = await cache.get<Forecast>(key, 'json');
    if (cached) return cached;
    const params = new URLSearchParams({
      latitude: String(location.lat),
      longitude: String(location.lon),
      timezone,
      timeformat: 'unixtime',
      forecast_days: '7',
      current: CURRENT.join(','),
      hourly: HOURLY.join(','),
      daily: DAILY.join(','),
    });
    const f = this.cfg.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    const res = await f(`${API}?${params}`, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`Open-Meteo failed: ${res.status}`);
    const body = (await res.json()) as Forecast;
    await cache.put(key, JSON.stringify(body), { expirationTtl: CACHE_SECONDS });
    return body;
  }
}
