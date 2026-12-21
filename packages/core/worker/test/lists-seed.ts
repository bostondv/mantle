import listsFixture from '../../../../fixtures/lists.json';
import { getDb, schema } from '../src/db/index.ts';
import { env } from './helpers.ts';

const db = getDb(env.DB);

/** Empties the list tables, the mock Tasks and the migration flag. Each test that needs lists seeds them itself. */
export async function resetLists(): Promise<void> {
  await db.delete(schema.itemLinks);
  await db.delete(schema.listSyncs);
  await db.delete(schema.listItems);
  await db.delete(schema.lists);
  await db.delete(schema.memberChoreLinks);
  await db.delete(schema.choreMirrors);
  await db.delete(schema.mockTasks);
  await db.delete(schema.mockTaskLists);
  await db.delete(schema.listMeta);
  await env.CACHE.delete('lists:migrated');
}

/** The app lists from fixtures/lists.json, as the seed script loads them (ids and positions kept). */
export async function seedAppLists(): Promise<void> {
  for (const l of listsFixture.lists) {
    await db.insert(schema.lists).values({
      id: l.id, title: l.title, kind: l.kind as 'shopping' | 'todo', color: l.color, emoji: l.emoji, position: l.position,
      created_by: null, created_at: 0, archived_at: null,
    });
  }
  for (const i of listsFixture.items) {
    await db.insert(schema.listItems).values({
      id: i.id, list_id: i.list_id, title: i.title, notes: i.notes, starred: 'starred' in i && !!i.starred, due: i.due, completed: i.completed, position: i.position,
      created_by: null, created_at: 0, updated_at: 0, deleted_at: null,
    });
  }
}

export { db as testDb };
