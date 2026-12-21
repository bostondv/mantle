/** Icon names used by the mocks; the rest are reserved for the real provider. */
export type WeatherCondition = 'sun' | 'partly' | 'cloud' | 'rain' | 'night' | 'storm' | 'snow' | 'fog';

export interface WeatherCurrent {
  time: string; // ISO with offset
  condition: WeatherCondition;
  condition_text: string;
  is_day: boolean;
  temp_c: number;
  feels_like_c: number;
  humidity_pct: number;
  wind_kmh: number;
  wind_gust_kmh: number;
  wind_dir_deg: number;
  precip_pct: number;
  pressure_hpa: number;
  uv_index: number;
  uv_label: 'Low' | 'Moderate' | 'High' | 'Very high' | 'Extreme';
  cloud_cover_pct: number;
}
export interface WeatherHour {
  time: string;
  condition: WeatherCondition;
  temp_c: number;
  precip_pct: number;
  wind_kmh: number;
  is_day: boolean;
}
export interface WeatherDay {
  date: string;
  condition: WeatherCondition;
  condition_text: string;
  high_c: number;
  low_c: number;
  precip_pct: number;
  precip_mm: number;
  uv_max: number;
  wind_max_kmh: number;
  sunrise: string;
  sunset: string;
}
/** GET /api/weather (the mock serves fixtures/weather.json as is). */
export interface WeatherResponse {
  location: { name: string; latitude: number; longitude: number; timezone: string };
  source: string;
  generated_at: string;
  current: WeatherCurrent;
  summary: {
    headline: string;
    body: string;
    rain_window: { start: string; end: string; peak_precip_pct: number } | null;
  };
  /** Next 24 hours, index 0 = now */
  hourly: WeatherHour[];
  /** Seven days, index 0 = today */
  daily: WeatherDay[];
}
