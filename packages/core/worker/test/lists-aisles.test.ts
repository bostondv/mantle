import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AisleId, ListResponse, TaskItem, TaskListInfo } from '@fd/shared';
import { getDb, schema } from '../src/db/index.ts';
import { AISLE_IDS, classifyWithAi, dictionaryAisle, normalizeName, placeAisle, validAisleOrder } from '../src/lists/aisles.ts';
import { env, signedInRequest } from './helpers.ts';
import { resetLists, seedAppLists } from './lists-seed.ts';

const db = getDb(env.DB);
const aisleOf = (title: string) => dictionaryAisle(normalizeName(title));

describe('normalizeName', () => {
  it.each([
    ['Avocados ×3', 'avocado'],
    ['2 Avocados', 'avocado'],
    ['x3 bananas', 'banana'],
    ['1 kg chicken thighs', 'chicken thigh'],
    ['Chicken thighs 1 kg', 'chicken thigh'],
    ['Bananas 1 bunch', 'banana'],
    ['Olive oil 3 L', 'olive oil'],
    ['Paper towels ×2 packs', 'paper towel'],
    ['Tortillas (large)', 'tortilla'],
    ['Cookies', 'cookie'],
    ['Berries!', 'berry'],
    ['Tomatoes', 'tomato'],
    ['Hummus', 'hummus'],
    ['2% milk', 'milk'],
    ['  Sparkling   Water ×12 ', 'sparkling water'],
  ])('%s -> %s', (title, name) => {
    expect(normalizeName(title)).toBe(name);
  });
  it('keeps the lowercased title when nothing is left', () => {
    expect(normalizeName('x3')).toBe('x3');
  });
});

describe('the built-in dictionary', () => {
  it.each<[string, AisleId]>([
    ['Baby spinach', 'produce'], ['Honeycrisp apples ×6', 'produce'], ['Limes ×4', 'produce'], ['Avocados ×3', 'produce'],
    ['Sourdough loaf', 'bakery'], ['Tortillas (large)', 'bakery'], ['Bagels', 'bakery'],
    ['Chicken thighs 1 kg', 'meat'], ['Salmon fillets ×2', 'meat'], ['Ground beef 1 lb', 'meat'], ['Bacon', 'meat'],
    ['Rotisserie chicken', 'deli'], ['Salami', 'deli'],
    ['Greek yogurt', 'dairy'], ['Aged cheddar', 'dairy'], ['Sour cream', 'dairy'], ['Eggs ×12', 'dairy'], ['Milk', 'dairy'], ['Butter', 'dairy'],
    ['Frozen peas', 'frozen'], ['Waffles', 'frozen'], ['Ice cream', 'frozen'], ['Frozen berries', 'frozen'],
    ['Rigatoni ×2', 'pantry'], ['Coffee beans', 'pantry'], ['Black beans ×2', 'pantry'], ['Peanut butter', 'pantry'], ['Olive oil 3 L', 'pantry'], ['Almond butter', 'pantry'],
    ['Potato chips', 'snacks'], ['Granola bars', 'snacks'],
    ['Sparkling water ×12', 'drinks'], ['Orange juice', 'drinks'], ['Red wine', 'drinks'], ['Kombucha ×4', 'drinks'],
    ['Dish soap', 'household'], ['Sandwich bags', 'household'], ['Paper towels ×2 packs', 'household'], ['Birthday candles', 'household'], ['Toilet paper', 'household'],
    ['Hand soap', 'personal'], ['Toothpaste', 'personal'], ['Shampoo', 'personal'],
  ])('%s -> %s', (title, aisle) => {
    expect(aisleOf(title)).toBe(aisle);
  });
  it('knows nothing about a made-up word', () => {
    expect(aisleOf('Flibbertigibbet')).toBeNull();
  });
});

describe('aisle_order validation helper', () => {
  it('needs every aisle once with other last', () => {
    expect(validAisleOrder(AISLE_IDS)).toBe(true);
    expect(validAisleOrder([...AISLE_IDS].reverse())).toBe(false);
    expect(validAisleOrder(AISLE_IDS.slice(0, -1))).toBe(false);
    expect(validAisleOrder([...AISLE_IDS.slice(0, -1), 'produce'])).toBe(false);
  });
});

describe('placeAisle', () => {
  beforeEach(resetLists);
  const aiThatSays = (reply: unknown) => ({ AI: { run: async () => reply } as unknown as typeof env.AI });

  it('uses the dictionary without asking the AI', async () => {
    let asked = false;
    const ai = { run: async () => { asked = true; return {}; } } as unknown as typeof env.AI;
    expect(await placeAisle({ AI: ai }, db, 'Milk')).toBe('dairy');
    expect(asked).toBe(false);
  });
  it('asks the AI for an unknown name and caches the answer as ai', async () => {
    expect(await placeAisle(aiThatSays({ response: { aisle: 'snacks' } }), db, 'Flibbertigibbet')).toBe('snacks');
    expect(await db.select().from(schema.aisleNames).where(eq(schema.aisleNames.name, 'flibbertigibbet')).get()).toMatchObject({ aisle: 'snacks', source: 'ai' });
    // the second time the cache answers: an AI that fails changes nothing
    const broken = { run: async () => { throw new Error('down'); } } as unknown as typeof env.AI;
    expect(await placeAisle({ AI: broken }, db, 'flibbertigibbet')).toBe('snacks');
  });
  it('is other when there is no AI, the AI fails, or it answers nonsense; never throws', async () => {
    expect(await placeAisle({}, db, 'Zzyzx')).toBe('other');
    expect(await placeAisle({ AI: { run: async () => { throw new Error('down'); } } as unknown as typeof env.AI }, db, 'Zzyzx')).toBe('other');
    expect(await placeAisle(aiThatSays({ response: '{"aisle":"moon"}' }), db, 'Zzyzx')).toBe('other');
    expect(await classifyWithAi({ run: async () => ({ response: '{"aisle":"pantry"}' }) }, 'x')).toBe('pantry');
  });
  it('a household correction beats the AI cache', async () => {
    await db.insert(schema.aisleNames).values({ name: 'zzyzx', aisle: 'pantry', source: 'user', updated_at: 1 });
    expect(await placeAisle({}, db, 'Zzyzx ×2')).toBe('pantry');
  });
});

describe('aisles on the lists API', () => {
  beforeEach(async () => {
    await resetLists();
    await db.delete(schema.aisleNames);
    await seedAppLists();
  });

  it('adding to a shopping list places the item; unknown names go to other', async () => {
    const as = await signedInRequest();
    const milk = await as.json<TaskItem>(await as.post('/api/lists/groceries/items', { title: 'Milk' }));
    expect(milk.aisle).toBe('dairy');
    const odd = await as.json<TaskItem>(await as.post('/api/lists/costco/items', { title: 'Zzyzx widget' }));
    expect(odd.aisle).toBe('other');
    const stored = await db.select().from(schema.listItems).where(eq(schema.listItems.id, milk.id)).get();
    expect(stored?.aisle).toBe('dairy');
  });

  it('GET a shopping list gives every item an aisle (stored, else computed)', async () => {
    const as = await signedInRequest();
    const body = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(body.items.every((i) => !!i.aisle)).toBe(true);
    expect(body.items.find((i) => i.title === 'Baby spinach')?.aisle).toBe('produce'); // seeded with no stored aisle
    expect(body.items.find((i) => i.title === 'Kombucha ×4')?.aisle).toBe('drinks');
  });

  it('a to-do list has no aisle on its items, and refuses one', async () => {
    const as = await signedInRequest();
    const body = await as.json<ListResponse>(await as.get('/api/lists/weekend'));
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((i) => !('aisle' in i))).toBe(true);
    const added = await as.json<TaskItem>(await as.post('/api/lists/weekend/items', { title: 'Milk' }));
    expect('aisle' in added).toBe(false);
    expect((await as.patch(`/api/lists/weekend/items/${added.id}`, { aisle: 'dairy' })).status).toBe(400);
  });

  it('PATCH aisle files the item and the correction beats the dictionary on another shopping list', async () => {
    const as = await signedInRequest();
    const a = await as.json<TaskItem>(await as.post('/api/lists/groceries/items', { title: 'Zzyzx widget' }));
    const res = await as.patch(`/api/lists/groceries/items/${a.id}`, { aisle: 'snacks' });
    expect(res.status).toBe(200);
    expect((await as.json<TaskItem>(res)).aisle).toBe('snacks');
    expect(await db.select().from(schema.aisleNames).where(eq(schema.aisleNames.name, 'zzyzx widget')).get()).toMatchObject({ aisle: 'snacks', source: 'user' });
    const b = await as.json<TaskItem>(await as.post('/api/lists/costco/items', { title: '2 Zzyzx widgets' }));
    expect(b.aisle).toBe('snacks');
    // beats the dictionary too
    const milk = await as.json<TaskItem>(await as.post('/api/lists/groceries/items', { title: 'Milk' }));
    await as.patch(`/api/lists/groceries/items/${milk.id}`, { aisle: 'drinks' });
    expect((await as.json<TaskItem>(await as.post('/api/lists/costco/items', { title: 'milk' }))).aisle).toBe('drinks');
  });

  it('editing the title places the item again', async () => {
    const as = await signedInRequest();
    const a = await as.json<TaskItem>(await as.post('/api/lists/groceries/items', { title: 'Milk' }));
    const edited = await as.json<TaskItem>(await as.patch(`/api/lists/groceries/items/${a.id}`, { title: 'Bacon' }));
    expect(edited.aisle).toBe('meat');
  });

  it('moving an item into a shopping list places it; into a to-do list drops the aisle', async () => {
    const as = await signedInRequest();
    const t = await as.json<TaskItem>(await as.post('/api/lists/weekend/items', { title: 'Butter' }));
    const moved = await as.json<TaskItem>(await as.patch(`/api/lists/weekend/items/${t.id}`, { list_id: 'costco' }));
    expect(moved.aisle).toBe('dairy');
    const back = await as.json<TaskItem>(await as.patch(`/api/lists/costco/items/${moved.id}`, { list_id: 'gifts' }));
    expect('aisle' in back).toBe(false);
  });

  it('PATCH list takes sort aisle and an aisle_order, and reads them back', async () => {
    const as = await signedInRequest();
    const order = ['dairy', 'produce', ...AISLE_IDS.filter((a) => a !== 'dairy' && a !== 'produce')];
    const res = await as.patch('/api/lists/groceries', { sort: 'aisle', aisle_order: order });
    expect(res.status).toBe(200);
    expect(await as.json<TaskListInfo>(res)).toMatchObject({ sort: 'aisle', aisle_order: order });
    const again = await as.json<ListResponse>(await as.get('/api/lists/groceries'));
    expect(again.list).toMatchObject({ sort: 'aisle', aisle_order: order });
    const reset = await as.json<TaskListInfo>(await as.patch('/api/lists/groceries', { aisle_order: null, sort: 'manual' }));
    expect(reset).toMatchObject({ sort: 'manual', aisle_order: null });
  });

  it.each([
    ['other not last', [...AISLE_IDS].reverse()],
    ['a missing aisle', AISLE_IDS.slice(0, -2).concat('other')],
    ['a repeat', [...AISLE_IDS.slice(0, -1), 'produce', 'other']],
    ['an unknown aisle', [...AISLE_IDS.slice(0, -2), 'moon', 'other']],
    ['not an array', 'produce'],
  ])('PATCH list rejects an aisle_order with %s', async (_, order) => {
    const as = await signedInRequest();
    expect((await as.patch('/api/lists/groceries', { aisle_order: order })).status).toBe(400);
  });

  it('PATCH item rejects an unknown aisle', async () => {
    const as = await signedInRequest();
    expect((await as.patch('/api/lists/groceries/items/groceries-1', { aisle: 'moon' })).status).toBe(400);
  });
});
