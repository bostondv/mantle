import { count, eq } from 'drizzle-orm';
import { schema } from '../db/index.ts';
import type { TaskListRow } from '../providers/types.ts';
import { failureOf, logTransient, tasksOf, type SyncCtx } from './ctx.ts';
import { newId } from './store.ts';

const { lists, listItems, listSyncs, itemLinks, listMeta, householdSettings } = schema;

/** KV: the migration has run (or there was nothing to migrate). */
export const MIGRATED_KEY = 'lists:migrated';

const CHUNK = 7; // 12 item columns: D1 binds at most 100 parameters per statement

/** The rows in slices of CHUNK: D1 caps the bound parameters of one statement. */
function chunked<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(rows.slice(i, i + CHUNK));
  return out;
}

/**
 * Imports the primary's Google Tasks lists into app lists, once (KV lists:migrated). It runs the first time the lists table
 * is empty and Google answers. Each list keeps its items (ticked state and order), and the primary is bound to the same
 * Tasks list with every item linked to its task, so nothing is pushed twice and Tasks itself does not change. The household's
 * chores list is not a shopping or to-do list, so it is skipped. The grocery setting moves to the app list that came from it.
 *
 * Google is read before anything is written. The app rows go in as children first and the lists last, in one batch, so a
 * run that stops early leaves no lists, and the next run starts clean.
 *
 * Returns 'waiting' while the primary's Google cannot be read (not connected, or Google down): the flag is not set then.
 */
export async function migrateLists(ctx: SyncCtx): Promise<'done' | 'waiting'> {
  const { env, db, household, clock } = ctx;
  if (await env.CACHE.get(MIGRATED_KEY)) return 'done';
  const [{ n }] = await db.select({ n: count() }).from(lists);
  if (n > 0) {
    // the app already has lists of its own: nothing to import
    await env.CACHE.put(MIGRATED_KEY, '1');
    return 'done';
  }

  const primary = household.primaryMember;
  const tasks = tasksOf(ctx, primary);
  let source: TaskListRow[];
  try {
    source = (await tasks.lists()).filter((l) => l.id !== household.choresList);
  } catch (err) {
    if (failureOf(err) === 'transient') logTransient('lists migration', err);
    return 'waiting';
  }

  const plan = [];
  for (const row of source) {
    const changes = (await tasks.changes(row.id, null))
      .filter((t) => !t.deleted && !t.cleared && t.title.trim())
      .sort((a, b) => a.position - b.position);
    plan.push({ row, changes });
  }

  const meta = new Map((await db.select().from(listMeta).all()).map((m) => [m.list_id, m]));
  const now = clock.now();
  // with no lists, every link, binding and item left in the tables is an orphan of an earlier run
  await db.delete(itemLinks);
  await db.delete(listSyncs);
  await db.delete(listItems);

  const listRows: (typeof lists.$inferInsert)[] = [];
  const itemRows: (typeof listItems.$inferInsert)[] = [];
  const linkRows: (typeof itemLinks.$inferInsert)[] = [];
  const syncRows: (typeof listSyncs.$inferInsert)[] = [];
  const appIdOf = new Map<string, string>();
  plan.forEach(({ row, changes }, position) => {
    const id = newId('l');
    appIdOf.set(row.id, id);
    const m = meta.get(row.id);
    listRows.push({
      id, title: row.title, kind: m?.kind ?? 'todo', color: m?.color ?? null, emoji: m?.emoji ?? null, position,
      created_by: null, created_at: now, archived_at: null,
    });
    const syncId = newId('sy');
    syncRows.push({
      id: syncId, list_id: id, member_id: primary, google_list_id: row.id, status: 'active', error: null, last_pulled_at: now, created_at: now,
    });
    changes.forEach((t, i) => {
      const itemId = newId('li');
      itemRows.push({
        id: itemId, list_id: id, title: t.title.trim(), notes: t.notes, due: t.due, completed: t.completed, position: i,
        created_by: null, created_at: now, updated_at: t.updated_at || now, deleted_at: null,
      });
      linkRows.push({ item_id: itemId, sync_id: syncId, task_id: t.id, google_updated: t.updated_at, synced_at: now });
    });
  });

  for (const rows of chunked(itemRows)) await db.insert(listItems).values(rows);
  for (const rows of chunked(linkRows)) await db.insert(itemLinks).values(rows);
  for (const rows of chunked(syncRows)) await db.insert(listSyncs).values(rows);
  if (!listRows.length) {
    await env.CACHE.put(MIGRATED_KEY, '1');
    return 'done';
  }

  // the lists and the grocery setting go in one batch, so the setting never names a list that is not there
  const grocery = household.groceryList || null;
  const newGrocery = (grocery && appIdOf.get(grocery)) || listRows.find((l) => l.kind === 'shopping')?.id || null;
  const statements = [
    ...chunked(listRows).map((rows) => db.insert(lists).values(rows)),
    ...(newGrocery !== grocery ? [db.update(householdSettings).set({ grocery_list: newGrocery }).where(eq(householdSettings.id, 1))] : []),
  ];
  await db.batch(statements as [(typeof statements)[number], ...(typeof statements)[number][]]);
  await env.CACHE.put(MIGRATED_KEY, '1');
  return 'done';
}
