import { and, eq, gte, isNull, max } from 'drizzle-orm';
import type { PatchTaskRequest, TaskItem } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { mockTaskLists, mockTasks as t } from '../db/schema.ts';
import type { Clock, TaskChange, TaskListRow, TasksProvider } from './types.ts';

type Row = typeof t.$inferSelect;

/**
 * Mock Google Tasks in local D1 (mock_task_lists, mock_tasks). Seeded from fixtures/lists.json. `owner` namespaces the
 * list ids by member ("<owner>:<list id>"), as each adult has their own Google account: the ids the provider takes and
 * returns are the plain Google ids. Without an owner the ids are stored as they are.
 */
export class MockTasksProvider implements TasksProvider {
  constructor(
    private db: Db,
    private clock: Clock,
    private owner = '',
  ) {}

  private stored(listId: string): string {
    return this.owner ? `${this.owner}:${listId}` : listId;
  }

  /** The plain id of a stored list id, or null when the list belongs to another owner. */
  private plain(storedId: string): string | null {
    if (!this.owner) return storedId;
    const prefix = `${this.owner}:`;
    return storedId.startsWith(prefix) ? storedId.slice(prefix.length) : null;
  }

  /** Removed rows stay as tombstones (removed_as), so the change feed can report them as Google does. */
  private onList(listId: string) {
    return and(eq(t.list_id, this.stored(listId)), isNull(t.removed_as));
  }

  private item(listId: string, r: Row): TaskItem {
    return { id: r.id, list_id: listId, title: r.title, notes: r.notes, due: r.due, completed: r.completed, position: r.position };
  }

  private change(r: Row): TaskChange {
    return {
      id: r.id, title: r.title, notes: r.notes, due: r.due, completed: r.completed,
      deleted: r.removed_as === 'deleted', cleared: r.removed_as === 'cleared', updated_at: r.updated_at, position: r.position, parent: r.parent,
    };
  }

  async lists(): Promise<TaskListRow[]> {
    const rows = await this.db.select().from(mockTaskLists).orderBy(mockTaskLists.position).all();
    return rows.flatMap((r) => {
      const id = this.plain(r.id);
      return id === null ? [] : [{ id, title: r.title, position: r.position }];
    });
  }

  async createList(title: string): Promise<TaskListRow> {
    const top = await this.db.select({ m: max(mockTaskLists.position) }).from(mockTaskLists).get();
    const id = `l-${crypto.randomUUID().slice(0, 8)}`;
    const position = (top?.m ?? -1) + 1;
    await this.db.insert(mockTaskLists).values({ id: this.stored(id), title, position });
    return { id, title, position };
  }

  async items(listId: string): Promise<TaskItem[]> {
    const rows = await this.db.select().from(t).where(this.onList(listId)).orderBy(t.position).all();
    // open items first (Tasks order), ticked items at the end
    return rows.map((r) => this.item(listId, r)).sort((a, b) => Number(a.completed) - Number(b.completed) || a.position - b.position);
  }

  async createTask(listId: string, input: { title: string; notes?: string; due?: string | null; completed?: boolean; parent?: string | null; previous?: string | null }): Promise<TaskChange> {
    const top = await this.db.select({ m: max(t.position) }).from(t).where(eq(t.list_id, this.stored(listId))).get();
    const row: Row = {
      id: `t-${crypto.randomUUID().slice(0, 8)}`, list_id: this.stored(listId), title: input.title, notes: input.notes ?? null,
      due: input.due ?? null, completed: input.completed ?? false, position: (top?.m ?? -1) + 1, parent: null, updated_at: this.clock.now(), removed_as: null,
    };
    await this.db.insert(t).values(row);
    // a subtask (or an explicit place) goes where tasks.insert would put it
    if (input.parent || input.previous) return (await this.moveTask(listId, row.id, input.previous ?? null, input.parent ?? null)) ?? this.change(row);
    return this.change(row);
  }

  async updateTask(listId: string, taskId: string, patch: { title?: string; notes?: string | null; due?: string | null; completed?: boolean }): Promise<TaskChange | null> {
    const set: Partial<typeof t.$inferInsert> = { updated_at: this.clock.now() };
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.due !== undefined) set.due = patch.due;
    if (patch.completed !== undefined) set.completed = patch.completed;
    const r = await this.db.update(t).set(set).where(and(eq(t.id, taskId), this.onList(listId))).returning().get();
    return r ? this.change(r) : null;
  }

  /** Positions order the tasks of one level (the top level, or the subtasks of one parent), as in Google. */
  async moveTask(listId: string, taskId: string, previousTaskId: string | null, parentTaskId: string | null = null): Promise<TaskChange | null> {
    const rows = await this.db.select().from(t).where(this.onList(listId)).orderBy(t.position).all();
    const moving = rows.find((r) => r.id === taskId);
    if (!moving) return null;
    const parent = parentTaskId && rows.some((r) => r.id === parentTaskId && !r.parent && r.id !== taskId) ? parentTaskId : null;
    const order = rows.filter((r) => r.id !== taskId && (r.parent ?? null) === parent);
    const at = previousTaskId ? order.findIndex((r) => r.id === previousTaskId) + 1 : 0;
    order.splice(at, 0, moving);
    const now = this.clock.now();
    for (let i = 0; i < order.length; i++) {
      const r = order[i]!;
      if (r.id === taskId) await this.db.update(t).set({ position: i, parent, updated_at: now }).where(eq(t.id, r.id));
      else if (r.position !== i) await this.db.update(t).set({ position: i }).where(eq(t.id, r.id));
    }
    const r = await this.db.select().from(t).where(eq(t.id, taskId)).get();
    return r ? this.change(r) : null;
  }

  async add(listId: string, input: { title: string; notes?: string; due?: string }): Promise<TaskItem> {
    const top = await this.db.select({ m: max(t.position) }).from(t).where(eq(t.list_id, this.stored(listId))).get();
    const row: Row = {
      id: `t-${crypto.randomUUID().slice(0, 8)}`, list_id: this.stored(listId), title: input.title, notes: input.notes ?? null,
      due: input.due ?? null, completed: false, position: (top?.m ?? -1) + 1, parent: null, updated_at: this.clock.now(), removed_as: null,
    };
    await this.db.insert(t).values(row);
    return this.item(listId, row);
  }

  async update(listId: string, itemId: string, patch: PatchTaskRequest): Promise<TaskItem | null> {
    const set: Partial<typeof t.$inferInsert> = { updated_at: this.clock.now() };
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.due !== undefined) set.due = patch.due;
    if (patch.completed !== undefined) set.completed = patch.completed;
    const r = await this.db.update(t).set(set).where(and(eq(t.id, itemId), this.onList(listId))).returning().get();
    return r ? this.item(listId, r) : null;
  }

  async remove(listId: string, itemId: string): Promise<boolean> {
    const r = await this.db.update(t).set({ removed_as: 'deleted', updated_at: this.clock.now() })
      .where(and(eq(t.id, itemId), this.onList(listId))).returning({ id: t.id });
    return r.length > 0;
  }

  async clearCompleted(listId: string): Promise<number> {
    const r = await this.db.update(t).set({ removed_as: 'cleared', updated_at: this.clock.now() })
      .where(and(this.onList(listId), eq(t.completed, true))).returning({ id: t.id });
    return r.length;
  }

  async changes(listId: string, since: number | null): Promise<TaskChange[]> {
    const rows = await this.db.select().from(t)
      .where(and(eq(t.list_id, this.stored(listId)), since === null ? undefined : gte(t.updated_at, since)))
      .orderBy(t.position).all();
    return rows.map((r) => this.change(r));
  }
}
