import type { WeatherCondition } from '@fd/shared';

/** Lucide icon per weather condition (mock names in design/mocks/weather.html: partly, rain, night...). */
const ICON: Record<WeatherCondition, string> = {
  sun: 'sun',
  partly: 'cloud-sun',
  cloud: 'cloud',
  rain: 'cloud-rain',
  night: 'moon-star',
  storm: 'cloud-lightning',
  snow: 'snowflake',
  fog: 'cloud-fog',
};

export const conditionIcon = (c: WeatherCondition): string => ICON[c];
