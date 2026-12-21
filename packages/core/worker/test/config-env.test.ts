import { describe, expect, it } from 'vitest';
import { exports } from 'cloudflare:workers';
import { env } from './helpers.ts';
import { getDb } from '../src/db/index.ts';
import type { Env } from '../src/env.ts';
import { getProviders } from '../src/providers/index.ts';
import { EXAMPLE_CONFIG } from './household.ts';
import { OpenMeteoWeatherProvider } from '../src/providers/open-meteo.ts';
import { MockWeatherProvider } from '../src/providers/mock-misc.ts';

// The test env is wrangler env.local (ENV=local, mocks, fixed clock). `production` is the same bindings with the
// production provider choices, to check what the Worker does outside local mode.
const production = {
  ...env,
  ENV: 'production',
  CALENDAR_PROVIDER: 'google',
  TASKS_PROVIDER: 'google',
  WEATHER_PROVIDER: 'open-meteo',
  IDENTITY_PROVIDER: 'google',
  RECIPE_EXTRACTOR: 'workers-ai',
  PAGE_FETCHER: 'fetch',
  CLOCK: 'system',
} as Env;

describe('provider selection by ENV', () => {
  it('local: mock providers and the fixed clock are allowed', () => {
    const p = getProviders(env as Env, getDb(env.DB), EXAMPLE_CONFIG);
    expect(p.clock.fixed).toBe(true);
    expect(p.weather).toBeInstanceOf(MockWeatherProvider);
  });

  it('production: real providers are built, with Open-Meteo for weather', () => {
    const p = getProviders(production, getDb(env.DB), EXAMPLE_CONFIG);
    expect(p.clock.fixed).toBe(false);
    expect(p.weather).toBeInstanceOf(OpenMeteoWeatherProvider);
  });

  it('production: a mock provider throws (every request then fails closed)', () => {
    expect(() => getProviders({ ...production, CALENDAR_PROVIDER: 'mock' }, getDb(env.DB), EXAMPLE_CONFIG))
      .toThrow('mock or fixed configuration outside ENV=local: CALENDAR_PROVIDER');
    expect(() => getProviders({ ...production, WEATHER_PROVIDER: 'mock', PAGE_FETCHER: 'mock' }, getDb(env.DB), EXAMPLE_CONFIG))
      .toThrow('WEATHER_PROVIDER, PAGE_FETCHER');
  });

  it('production: the fixed clock throws', () => {
    expect(() => getProviders({ ...production, CLOCK: 'fixed' }, getDb(env.DB), EXAMPLE_CONFIG)).toThrow('CLOCK=fixed');
  });
});

describe('local mode answers only on localhost', () => {
  it('refuses a public Host with 500', async () => {
    const res = await exports.default.fetch(new Request('http://family.example.com/signin'));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'local mode only on localhost' });
  });

  it('refuses names that only start with localhost', async () => {
    const res = await exports.default.fetch(new Request('http://localhost.example.com/signin'));
    expect(res.status).toBe(500);
  });

  it.each([
    'http://localhost:5173/signin',
    'http://127.0.0.1:5173/signin',
    'http://[::1]:5173/signin',
    'http://app.localhost:5173/signin',
  ])('serves %s', async (url) => {
    const res = await exports.default.fetch(new Request(url));
    expect(res.status).toBe(200);
  });
});
