import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import type { McpScope, McpTokenCreated } from '@fd/shared';
import { env, householdRpc, ORIGIN, requestsWith, signedInRequest, workerFetch, type SignedIn } from './helpers.ts';
import { householdWithPrimary } from './household.ts';

let morgan: SignedIn;
let write: string;
let read: string;

async function makeToken(as: SignedIn, scope: McpScope, name = 'Claude Code'): Promise<McpTokenCreated> {
  const res = await as.post('/api/me/mcp-tokens', { name, scope });
  expect(res.status).toBe(201);
  return res.json();
}

/** A request as an assistant sends it: no Origin, no cookie. */
function mcp(token: string | null, method: string, params: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
  return exports.default.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
}

const toolNames = async (token: string): Promise<string[]> => {
  const res = await mcp(token, 'tools/list');
  expect(res.status).toBe(200);
  return ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
};

/** A tool call's answer: its JSON, and whether the tool refused. */
async function call(token: string, name: string, args: object = {}): Promise<{ isError: boolean; data: any }> {
  const res = await mcp(token, 'tools/call', { name, arguments: args });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
  if (!body.result) return { isError: true, data: body.error };
  const text = body.result.content[0]!.text;
  return { isError: !!body.result.isError, data: text.startsWith('{') ? JSON.parse(text) : text };
}

async function ok(name: string, args: object = {}): Promise<any> {
  const res = await call(write, name, args);
  expect(res.isError, `${name}: ${JSON.stringify(res.data)}`).toBe(false);
  expect(res.data.timezone).toBeTruthy();
  return res.data;
}

beforeAll(async () => {
  morgan = await signedInRequest('morgan');
  write = (await makeToken(morgan, 'read_write')).token;
  read = (await makeToken(morgan, 'read', 'Reader')).token;
  for (const [path, body] of [
    ['/api/lists', { title: 'Groceries', kind: 'shopping' }],
    ['/api/chores', { title: 'Feed the dog', type: 'chore', profile_ids: ['jamie'], rrule: 'FREQ=DAILY' }],
    ['/api/recipes', { title: 'Tomato soup', servings: 4, ingredients: [{ raw: '6 tomatoes' }, { raw: '1 onion' }], steps: ['Simmer.'] }],
  ] as const) {
    expect((await morgan.post(path, body)).status).toBe(201);
  }
});

describe('sign-in', () => {
  it('refuses no token, a bad token and a session cookie', async () => {
    for (const res of [
      await mcp(null, 'tools/list'),
      await mcp('fdm_nonsense', 'tools/list'),
      await mcp(`${write}x`, 'tools/list'),
      await mcp(write.replace(/^[^.]+/, 'otherhousehold'), 'tools/list'),
      await mcp(null, 'tools/list', {}, { cookie: morgan.cookie }),
    ]) {
      expect(res.status).toBe(401);
    }
  });

  it('refuses another site’s Origin, and allows this one', async () => {
    expect((await mcp(write, 'tools/list', {}, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await mcp(write, 'tools/list', {}, { origin: 'null' })).status).toBe(403);
    expect((await mcp(write, 'tools/list', {}, { origin: ORIGIN })).status).toBe(200);
  });

  it('answers only POST', async () => {
    const res = await exports.default.fetch(new Request(`${ORIGIN}/mcp`, { headers: { authorization: `Bearer ${write}` } }));
    expect(res.status).toBe(405);
  });

  it('keeps another household to itself', async () => {
    const other = await householdWithPrimary();
    const theirs = (await makeToken(requestsWith(other.cookie), 'read_write')).token;
    await ok('add_note', { title: 'only at home' });
    expect((await call(theirs, 'list_notes')).data.notes).toEqual([]);
    // their secret under our household id does not verify
    const forged = [write.split('.')[0], ...theirs.split('.').slice(1)].join('.');
    expect((await mcp(forged, 'tools/list')).status).toBe(401);
  });

  it('refuses a revoked token', async () => {
    const made = await makeToken(morgan, 'read', 'Short-lived');
    expect((await mcp(made.token, 'tools/list')).status).toBe(200);
    expect((await morgan.del(`/api/me/mcp-tokens/${made.id}`)).status).toBe(200);
    expect((await mcp(made.token, 'tools/list')).status).toBe(401);
  });

  it('revokes a member’s tokens when their email changes', async () => {
    const theirs = (await makeToken(await signedInRequest('jamie'), 'read')).token;
    expect((await morgan.patch('/api/household/members/jamie', { email: 'new-jamie@example.com' })).status).toBe(200);
    expect((await mcp(theirs, 'tools/list')).status).toBe(401);
  });

  it('lists a member only their own tokens, with last use and without the token', async () => {
    await mcp(write, 'tools/list');
    const list = (await (await morgan.get('/api/me/mcp-tokens')).json()) as { tokens: { name: string; last_used_at: number | null }[]; url: string };
    expect(list.url.endsWith('/mcp')).toBe(true);
    expect(list.tokens.find((t) => t.name === 'Claude Code')!.last_used_at).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain('fdm_');
  });
});

describe('protocol', () => {
  it.each(['legacy', 'auto'] as const)('serves the SDK client (%s)', async (mode) => {
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${write}` } },
        fetch: (url, init) => exports.default.fetch(new Request(url, init as RequestInit)),
      }),
    );
    expect(client.getServerVersion()).toMatchObject({ title: 'Mantle', icons: [{ mimeType: 'image/png' }] });
    expect((await client.listTools()).tools.length).toBe(23);
    const res = await client.callTool({ name: 'list_members', arguments: {} });
    expect(res.isError).toBeFalsy();
    await client.close();
  });
});

describe('scope', () => {
  it('hides the write tools from a read token and refuses to run them', async () => {
    expect((await toolNames(read)).sort()).toEqual(
      ['get_list', 'get_meal_plan', 'get_recipe', 'get_today', 'list_chores', 'list_events', 'list_lists', 'list_members', 'list_notes', 'search_recipes'].sort(),
    );
    expect((await toolNames(write)).length).toBe(23);
    const res = await call(read, 'add_note', { title: 'should not exist' });
    expect(res.isError).toBe(true);
    expect(JSON.stringify((await call(read, 'list_notes')).data)).not.toContain('should not exist');
  });
});

describe('tools', () => {
  it('get_today and list_members', async () => {
    const today = await ok('get_today');
    expect(today.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const members = await ok('list_members');
    expect(members.members.map((m: { id: string }) => m.id)).toContain('morgan');
    expect(JSON.stringify(members)).not.toContain('@');
  });

  it('create_event, update_event and list_events', async () => {
    const { date } = await ok('get_today');
    const made = await ok('create_event', { title: 'Dentist', start: `${date}T15:00`, members: ['Morgan'] });
    expect(made.event.start).toContain(`${date}T15:00:00`);
    expect(made.event.end).toContain(`${date}T16:00:00`);
    const allDay = await ok('create_event', { title: 'Trip', start: date });
    expect(allDay.event).toMatchObject({ start: date, end: date, all_day: true });
    const moved = await ok('update_event', { event_id: made.event.id, title: 'Orthodontist', start: `${date}T17:00`, end: `${date}T18:00` });
    expect(moved.event).toMatchObject({ title: 'Orthodontist' });
    const listed = await ok('list_events', { from: date, to: date, member: 'morgan' });
    expect(listed.events.map((e: { title: string }) => e.title)).toEqual(expect.arrayContaining(['Orthodontist', 'Trip']));
  });

  it('list_lists, get_list, add_list_items and update_list_item', async () => {
    const { lists } = await ok('list_lists');
    const shopping = lists.find((l: { kind: string }) => l.kind === 'shopping');
    const added = await ok('add_list_items', { list: shopping.title.toUpperCase(), items: ['Oat milk', 'Oat flour'] });
    expect(added.added).toHaveLength(2);

    const ambiguous = await call(write, 'update_list_item', { list: shopping.id, item: 'oat', checked: true });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.data.choices.map((c: { name: string }) => c.name).sort()).toEqual(['Oat flour', 'Oat milk']);

    expect((await ok('update_list_item', { list: shopping.id, item: 'oat milk', checked: true })).item.checked).toBe(true);
    expect((await ok('update_list_item', { list: shopping.id, item: 'oat milk', checked: false })).item.checked).toBe(false);
    expect((await ok('update_list_item', { list: shopping.id, item: 'oat flour', title: 'Rye flour' })).item.title).toBe('Rye flour');
    const got = await ok('get_list', { list: shopping.id });
    expect(got.items.map((i: { title: string }) => i.title)).toEqual(expect.arrayContaining(['Oat milk', 'Rye flour']));
  });

  it('list_chores and complete_chore', async () => {
    const before = await ok('list_chores');
    const chore = before.chores.find((c: { done: boolean; up_for_grabs?: boolean }) => !c.done && !c.up_for_grabs);
    const args = { chore: chore.chore_id, member: chore.member };
    expect((await ok('complete_chore', args)).done).toBe(true);
    expect((await ok('complete_chore', args)).done).toBe(true); // again: nothing changes
    const isDone = async () =>
      (await ok('list_chores', { member: chore.member })).chores.find((c: { chore_id: string; date: string }) => c.chore_id === chore.chore_id)?.done;
    expect(await isDone()).toBe(true);
    expect((await ok('complete_chore', { ...args, undo: true })).done).toBe(false);
    expect(await isDone()).toBe(false);
  });

  it('search_recipes, get_recipe, set_meal, get_meal_plan and add_recipe_to_groceries', async () => {
    const found = await ok('search_recipes');
    const first = found.recipes[0];
    const recipe = await ok('get_recipe', { recipe: first.title });
    expect(recipe.id).toBe(first.id);
    expect(recipe.ingredients.length).toBeGreaterThan(0);

    const { date } = await ok('get_today');
    expect(await ok('set_meal', { date, meal: 'lunch', recipe: first.id })).toMatchObject({ title: first.title });
    const plan = await ok('get_meal_plan', { from: date, to: date });
    expect(plan.meals).toEqual(expect.arrayContaining([expect.objectContaining({ meal: 'lunch', recipe_id: first.id })]));

    const groceries = await ok('add_recipe_to_groceries', { recipe: first.id });
    expect(groceries.added).toBeGreaterThan(0);
    expect((await ok('add_recipe_to_groceries', { recipe: first.id })).added).toBe(0); // already on the list
  });

  it('create_recipe and update_recipe, changing only what is given', async () => {
    const made = await ok('create_recipe', {
      title: 'Bean tacos', servings: 4, notes: 'Kids like it', source_url: 'https://www.example.com/tacos',
      ingredients: ['2 cups black beans', '8 tortillas'], steps: ['Warm the beans.'],
    });
    await ok('update_recipe', { recipe: 'bean tacos', cook_minutes: 15 });
    const got = await ok('get_recipe', { recipe: made.recipe.id });
    expect(got).toMatchObject({
      servings: 4, minutes: 15, notes: 'Kids like it', source_url: 'https://www.example.com/tacos',
      ingredients: ['2 cups black beans', '8 tortillas'], steps: ['Warm the beans.'],
    });
    await ok('update_recipe', { recipe: made.recipe.id, ingredients: ['1 can beans'] });
    expect((await ok('get_recipe', { recipe: made.recipe.id })).ingredients).toEqual(['1 can beans']);
    expect((await call(write, 'update_recipe', { recipe: made.recipe.id })).isError).toBe(true);
    expect((await call(write, 'update_recipe', { recipe: made.recipe.id, ingredients: [] })).isError).toBe(true);
  });

  it('import_recipe saves the page, and add_week_to_groceries shops for the plan', async () => {
    const imported = await ok('import_recipe', { url: 'https://www.example-recipes.test/chili' });
    expect(imported.recipe.title).toBe('Weeknight Turkey Chili');
    expect((await ok('get_recipe', { recipe: imported.recipe.id })).ingredients).toHaveLength(14);
    expect((await call(write, 'import_recipe', { url: 'https://www.example-recipes.test/nothing-here' })).data.error).toBe('fetch_failed');

    await ok('set_meal', { date: '2027-03-03', meal: 'dinner', recipe: imported.recipe.id });
    const week = await ok('add_week_to_groceries', { date: '2027-03-05' });
    expect(week.recipes).toEqual([{ date: '2027-03-03', meal: 'dinner', title: 'Weeknight Turkey Chili' }]);
    expect(week.added).toBeGreaterThan(0);
    expect((await ok('add_week_to_groceries', { date: '2027-03-01' })).added).toBe(0);
  });

  it('create_chore', async () => {
    const made = await ok('create_chore', { title: 'Water plants', members: ['Morgan'], repeat: 'FREQ=DAILY', stars: 2 });
    const { chores } = await ok('list_chores', { member: 'morgan' });
    expect(chores).toEqual(expect.arrayContaining([expect.objectContaining({ chore_id: made.chore.id, title: 'Water plants', stars: 2 })]));
    expect((await call(write, 'create_chore', { title: 'x', members: ['Nobody'] })).isError).toBe(true);
  });

  it('add_note and list_notes', async () => {
    await ok('add_note', { title: 'Wifi', body: 'On the fridge' });
    const res = await ok('list_notes', { query: 'fridge' });
    expect(res.notes).toEqual([expect.objectContaining({ title: 'Wifi', body: 'On the fridge' })]);
  });

  it('passes a route’s own refusal on', async () => {
    const res = await call(write, 'update_event', { event_id: 'builtin.nothing', title: 'x' });
    expect(res.isError).toBe(true);
    expect(res.data.error).toBeTruthy();
  });
});

describe('a household on no plan', () => {
  it('can read, has its writes refused plan_required, and can still revoke a token', async () => {
    const spare = await makeToken(morgan, 'read', 'Spare');
    const { SELF_ENTITLEMENTS } = await import('../src/entitlements/plan.ts');
    await householdRpc().setEntitlements({ ...SELF_ENTITLEMENTS, plan: 'none' });
    try {
      expect((await call(write, 'list_notes')).isError).toBe(false);
      const res = await call(write, 'add_note', { title: 'refused' });
      expect(res).toMatchObject({ isError: true, data: { error: 'plan_required', plan: 'none' } });
      expect((await morgan.del(`/api/me/mcp-tokens/${spare.id}`)).status).toBe(200);
      expect((await morgan.post('/api/me/mcp-tokens', { name: 'No', scope: 'read' })).status).toBe(402);
    } finally {
      await householdRpc().setEntitlements(SELF_ENTITLEMENTS);
    }
  });
});

describe('tokens', () => {
  it('are for signed-in adults, and only a hash is kept', async () => {
    expect((await workerFetch('/api/me/mcp-tokens')).status).toBe(401);
    const rows = await env.DB.prepare('select token_hash from mcp_tokens').all<{ token_hash: string }>();
    for (const row of rows.results) expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
