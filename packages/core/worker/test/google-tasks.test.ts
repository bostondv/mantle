import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleTasksProvider } from '../src/providers/google-tasks.ts';
import { connectAccount, empty, env, json, PRIMARY, resetGoogle, stubGoogle } from './google-fake.ts';

const provider = () => new GoogleTasksProvider(env, PRIMARY);
const LIST = '/tasks/v1/lists/L1/tasks';

beforeEach(async () => {
  await resetGoogle();
  await connectAccount();
});
afterEach(() => vi.restoreAllMocks());

describe('tasks lists', () => {
  it('reads every task list, following pages', async () => {
    const g = stubGoogle((s) =>
      s.url.searchParams.get('pageToken') === 'more'
        ? json({ items: [{ id: 'L2', title: 'Groceries' }] })
        : json({ items: [{ id: 'L1', title: 'To do' }], nextPageToken: 'more' }),
    );
    const lists = await provider().lists();
    expect(lists).toEqual([
      { id: 'L1', title: 'To do', position: 0 },
      { id: 'L2', title: 'Groceries', position: 1 },
    ]);
    expect(g.api()[0]!.url.pathname).toBe('/tasks/v1/users/@me/lists');
  });
});

describe('tasks items', () => {
  it('asks for completed and hidden items, and returns open items before ticked ones', async () => {
    const g = stubGoogle(() =>
      json({
        items: [
          { id: 'b', title: 'Milk', status: 'completed', position: '00000000000000000002' },
          { id: 'a', title: 'Eggs', status: 'needsAction', position: '00000000000000000001' },
          { id: 'c', title: 'Bread', status: 'needsAction', position: '00000000000000000003' },
        ],
      }),
    );
    const items = await provider().items('L1');
    expect(g.api()[0]!.url.searchParams.get('showCompleted')).toBe('true');
    expect(g.api()[0]!.url.searchParams.get('showHidden')).toBe('true');
    expect(items.map((i) => [i.id, i.completed])).toEqual([
      ['a', false],
      ['c', false],
      ['b', true],
    ]);
    expect(items[0]).toEqual({ id: 'a', list_id: 'L1', title: 'Eggs', notes: null, due: null, completed: false, position: 1 });
  });

  it('drops cleared (hidden) and deleted items', async () => {
    stubGoogle(() =>
      json({
        items: [
          { id: 'x', title: 'Cleared', status: 'completed', hidden: true, position: '1' },
          { id: 'y', title: 'Gone', status: 'needsAction', deleted: true, position: '2' },
          { id: 'z', title: 'Here', status: 'needsAction', position: '3' },
        ],
      }),
    );
    expect((await provider().items('L1')).map((i) => i.id)).toEqual(['z']);
  });

  it('reads a date-only due from the midnight UTC value Google stores', async () => {
    stubGoogle(() => json({ items: [{ id: 'd', title: 'Pay', status: 'needsAction', due: '2026-10-12T00:00:00.000Z', notes: 'Hydro' }] }));
    const [item] = await provider().items('L1');
    expect(item).toMatchObject({ due: '2026-10-12', notes: 'Hydro' });
  });

  it('follows pages', async () => {
    const g = stubGoogle((s) =>
      s.url.searchParams.get('pageToken') === 'p2'
        ? json({ items: [{ id: 'two', title: 'Two', status: 'needsAction' }] })
        : json({ items: [{ id: 'one', title: 'One', status: 'needsAction' }], nextPageToken: 'p2' }),
    );
    expect((await provider().items('L1')).map((i) => i.id)).toEqual(['one', 'two']);
    expect(g.api()).toHaveLength(2);
  });
});

describe('tasks writes', () => {
  it('adds an item with a date-only due as midnight UTC', async () => {
    const g = stubGoogle(() => json({ id: 'n1', title: 'Avocados ×3', status: 'needsAction', due: '2026-10-13T00:00:00.000Z', position: '7' }));
    const item = await provider().add('L1', { title: 'Avocados ×3', due: '2026-10-13' });
    const [call] = g.api();
    expect(call!.method).toBe('POST');
    expect(call!.url.pathname).toBe(LIST);
    expect(JSON.parse(call!.text)).toEqual({ title: 'Avocados ×3', due: '2026-10-13T00:00:00.000Z' });
    expect(item).toMatchObject({ id: 'n1', list_id: 'L1', due: '2026-10-13', completed: false, position: 7 });
  });

  it('ticks an item with status, and unticks it back to needsAction', async () => {
    const g = stubGoogle(() => json({ id: 't1', title: 'Milk', status: 'completed', position: '3' }));
    const done = await provider().update('L1', 't1', { completed: true });
    expect(g.api()[0]!.method).toBe('PATCH');
    expect(g.api()[0]!.url.pathname).toBe(`${LIST}/t1`);
    expect(JSON.parse(g.api()[0]!.text)).toEqual({ status: 'completed' });
    expect(done).toMatchObject({ completed: true });

    stubGoogle(() => json({ id: 't1', title: 'Milk', status: 'needsAction' }));
    const open = await provider().update('L1', 't1', { completed: false });
    expect(open).toMatchObject({ completed: false });
  });

  it('renames, sets notes, and sets or clears the due date', async () => {
    const g = stubGoogle(() => json({ id: 't2', title: 'Oat milk', status: 'needsAction' }));
    await provider().update('L1', 't2', { title: 'Oat milk', notes: null, due: '2026-10-14' });
    expect(JSON.parse(g.api()[0]!.text)).toEqual({ title: 'Oat milk', notes: '', due: '2026-10-14T00:00:00.000Z' });

    await provider().update('L1', 't2', { due: null });
    expect(JSON.parse(g.api()[1]!.text)).toEqual({ due: null });
  });

  it('createTask/updateTask send due as midnight UTC, omit it when unset, and clear it with null', async () => {
    const g = stubGoogle(() => json({ id: 'n2', title: 'Rake', status: 'needsAction', due: '2026-10-12T00:00:00.000Z', updated: '2026-10-12T10:00:00.000Z' }));
    const created = await provider().createTask('L1', { title: 'Rake', due: '2026-10-12' });
    expect(JSON.parse(g.api()[0]!.text)).toMatchObject({ title: 'Rake', due: '2026-10-12T00:00:00.000Z' });
    expect(created.due).toBe('2026-10-12');
    await provider().createTask('L1', { title: 'No date', due: null });
    expect(JSON.parse(g.api()[1]!.text)).not.toHaveProperty('due');
    await provider().updateTask('L1', 'n2', { due: '2026-10-15' });
    expect(JSON.parse(g.api()[2]!.text)).toEqual({ due: '2026-10-15T00:00:00.000Z' });
    await provider().updateTask('L1', 'n2', { due: null });
    expect(JSON.parse(g.api()[3]!.text)).toEqual({ due: null });
  });

  it('update returns null for a missing item', async () => {
    stubGoogle(() => json({ error: { code: 404 } }, 404));
    expect(await provider().update('L1', 'gone', { completed: true })).toBeNull();
  });

  it('removes an item, and a missing one is false', async () => {
    const g = stubGoogle(() => empty(204));
    expect(await provider().remove('L1', 't1')).toBe(true);
    expect(g.api()[0]!.method).toBe('DELETE');

    stubGoogle(() => empty(404));
    expect(await provider().remove('L1', 'gone')).toBe(false);
  });

  it('clear counts the ticked items it can see, then calls tasks.clear', async () => {
    const g = stubGoogle((s) => {
      if (s.method === 'GET') {
        return json({
          items: [
            { id: 'a', status: 'completed', position: '1' },
            { id: 'b', status: 'needsAction', position: '2' },
            { id: 'c', status: 'completed', position: '3' },
            { id: 'old', status: 'completed', hidden: true, position: '0' },
          ],
        });
      }
      return empty(204);
    });
    expect(await provider().clearCompleted('L1')).toBe(2);
    const clear = g.api()[1]!;
    expect(clear.method).toBe('POST');
    expect(clear.url.pathname).toBe('/tasks/v1/lists/L1/clear');
  });

  it('does not call clear when nothing is ticked', async () => {
    const g = stubGoogle(() => json({ items: [{ id: 'b', status: 'needsAction', position: '1' }] }));
    expect(await provider().clearCompleted('L1')).toBe(0);
    expect(g.api().map((c) => c.method)).toEqual(['GET']);
  });
});
