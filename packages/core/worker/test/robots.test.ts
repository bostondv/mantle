import { describe, expect, it } from 'vitest';
import { isPublicPath } from '../src/auth/gate.ts';
import { signedInRequest, workerFetch } from './helpers.ts';

describe('search engines', () => {
  it('get X-Robots-Tag noindex on public, gated and signed-in responses', async () => {
    const as = await signedInRequest('morgan');
    for (const res of [await workerFetch('/signin'), await workerFetch('/api/household'), await as.get('/api/household')]) {
      expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
    }
  });

  it('can read robots.txt without a session', () => {
    expect(isPublicPath('/robots.txt')).toBe(true);
  });
});
