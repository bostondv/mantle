import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { PantryResponse } from '@fd/shared';
import { pantryStaples } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';

/**
 * Pantry staples (plan section 5): things the household always has; they start unticked in the grocery preview.
 *  - GET /api/pantry  (PantryResponse, sorted)
 *  - PUT /api/pantry {items}  replaces the whole list (names are lowercased, trimmed, de-duplicated)
 */
export const pantryRoutes = new Hono<AppEnv>();

export async function loadPantry(db: AppEnv['Variables']['db']): Promise<string[]> {
  return (await db.select().from(pantryStaples).all()).map((r) => r.item).sort((a, b) => a.localeCompare(b));
}

pantryRoutes.get('/', async (c) => c.json({ items: await loadPantry(c.var.db) } satisfies PantryResponse));

pantryRoutes.put('/', zValidator('json', z.object({ items: z.array(z.string().max(80)).max(500) })), async (c) => {
  const items = [...new Set(c.req.valid('json').items.map((i) => i.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const db = c.var.db;
  const inserts = [];
  for (let i = 0; i < items.length; i += 90) inserts.push(db.insert(pantryStaples).values(items.slice(i, i + 90).map((item) => ({ item }))));
  await db.batch([db.delete(pantryStaples), ...inserts] as never);
  return c.json({ items } satisfies PantryResponse);
});
