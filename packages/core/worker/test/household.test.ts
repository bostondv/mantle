import { describe, expect, it } from 'vitest';
import { signedInRequest } from './helpers.ts';

describe('household and clock', () => {
  it('GET /api/household returns members, time zone and clock', async () => {
    const as = await signedInRequest();
    const h = await as.json<{ timezone: string; groceryList: string; members: { id: string; email?: string }[] }>(await as.get('/api/household'));
    expect(h.timezone).toBe('America/Toronto');
    expect(h.groceryList).toBe('groceries');
    expect(h.members.find((m) => m.id === 'morgan')?.email).toBe('morgan@example.com');
  });
  it('GET /api/clock is fixed', async () => {
    const as = await signedInRequest();
    const c = await as.json<{ now: number; fixed: boolean; timezone: string }>(await as.get('/api/clock'));
    expect(c.fixed).toBe(true);
    expect(c.now).toBe(Date.UTC(2026, 9, 12, 19, 20));
  });
});
