import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../src/db/index.ts';
import { drafts } from '../src/db/schema.ts';
import { purgeStaleDrafts } from '../src/meals/draftstore.ts';
import { env } from './helpers.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 13, 12);
const db = getDb(env.DB);

type Row = typeof drafts.$inferInsert;
const full = { title: 'Lentil soup', servings: 4, ingredients: [{ raw: '1 onion' }], steps: ['Chop the onion'] };
const blank = { title: 'New recipe', servings: null, ingredients: [], steps: [] };

/** One draft row: `age` in days before NOW (fractions allowed). */
const row = (id: string, o: { status?: Row['status']; age: number; data: unknown; input_ref?: string | null }): Row => ({
  id,
  source_type: 'manual',
  status: o.status ?? 'ready',
  input_ref: o.input_ref ?? null,
  draft_json: o.data,
  created_by: 'morgan',
  created_at: NOW - o.age * DAY,
  updated_at: NOW - o.age * DAY,
});

beforeEach(async () => {
  await db.delete(drafts);
});

describe('purgeStaleDrafts (nightly)', () => {
  it('deletes unsaved drafts older than 7 days, with their R2 photos, and keeps younger ones', async () => {
    await env.PHOTOS.put('drafts/old-copy.jpg', 'copy');
    await env.PHOTOS.put('drafts/old-photo.webp', 'photo');
    await env.PHOTOS.put('drafts/young.webp', 'keep');
    await db.insert(drafts).values([
      row('old', { age: 8, data: { ...full, photo_key: 'drafts/old-photo.webp' }, input_ref: 'drafts/old-copy.jpg' }),
      row('young', { age: 6.5, data: { ...full, photo_key: 'drafts/young.webp' } }),
    ]);

    expect(await purgeStaleDrafts(db, env.PHOTOS, NOW)).toBe(1);
    expect((await db.select({ id: drafts.id }).from(drafts).all()).map((r) => r.id)).toEqual(['young']);
    expect(await env.PHOTOS.head('drafts/old-copy.jpg')).toBeNull();
    expect(await env.PHOTOS.head('drafts/old-photo.webp')).toBeNull();
    expect(await env.PHOTOS.head('drafts/young.webp')).not.toBeNull();
  });

  it('deletes blank drafts (no title, ingredients or steps) older than 1 day, and keeps newer blank ones', async () => {
    await db.insert(drafts).values([
      row('blank-old', { age: 1.5, data: blank }),
      row('blank-empty-title', { age: 2, data: { ...blank, title: '   ' } }),
      row('blank-new', { age: 0.5, data: blank }),
    ]);

    expect(await purgeStaleDrafts(db, env.PHOTOS, NOW)).toBe(2);
    expect((await db.select({ id: drafts.id }).from(drafts).all()).map((r) => r.id)).toEqual(['blank-new']);
  });

  it('keeps a draft that has a title, ingredients or steps, however old it is short of 7 days', async () => {
    await db.insert(drafts).values([
      row('titled-only', { age: 3, data: { ...blank, title: 'Toast' } }),
      row('with-steps', { age: 3, data: { ...blank, steps: ['Toast it'] } }),
      row('with-ingredient', { age: 3, data: { ...blank, ingredients: [{ raw: 'bread' }] } }),
    ]);

    expect(await purgeStaleDrafts(db, env.PHOTOS, NOW)).toBe(0);
    expect(await db.select().from(drafts).all()).toHaveLength(3);
  });

  it('never deletes a saved recipe draft, even a blank one from long ago', async () => {
    await db.insert(drafts).values(row('saved', { status: 'saved', age: 40, data: { ...blank, saved_recipe_id: 'rcp-1' } }));

    expect(await purgeStaleDrafts(db, env.PHOTOS, NOW)).toBe(0);
    expect(await db.select().from(drafts).all()).toHaveLength(1);
  });

  it('treats a pending import with no data like any unsaved draft: gone after 7 days, kept before', async () => {
    await db.insert(drafts).values([
      row('pending-old', { status: 'pending', age: 8, data: null }),
      row('pending-new', { status: 'pending', age: 2, data: null }),
    ]);

    expect(await purgeStaleDrafts(db, env.PHOTOS, NOW)).toBe(1);
    expect((await db.select({ id: drafts.id }).from(drafts).all()).map((r) => r.id)).toEqual(['pending-new']);
  });
});
