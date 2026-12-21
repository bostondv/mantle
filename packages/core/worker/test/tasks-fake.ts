/**
 * An in-memory Google Tasks for one adult, for the sync engine's tests. Writes take their `updated` time from `now()` (the
 * test's clock); Google-side edits made by the test take an explicit time, so last-writer-wins can be exercised exactly.
 * Failures can be injected per method, and `disconnected` makes every call behave as a revoked grant.
 */
import type { PatchTaskRequest, TaskItem } from '@fd/shared';
import { GoogleNotConnected } from '../src/google/tokens.ts';
import type { TaskChange, TaskListRow, TasksProvider } from '../src/providers/types.ts';

interface FTask {
  id: string;
  list_id: string;
  title: string;
  notes: string | null;
  due: string | null;
  completed: boolean;
  deleted: boolean;
  updated_at: number;
  position: number;
  parent: string | null;
}

export class FakeTasks implements TasksProvider {
  readonly lists_ = new Map<string, TaskListRow>();
  readonly tasks = new Map<string, FTask>();
  /** Calls by method name, in order, with the task id where there is one. */
  readonly calls: { method: string; id?: string }[] = [];
  disconnected = false;
  private failures: { method: string; error: Error }[] = [];
  private seq = 0;

  constructor(private now: () => number) {}

  /** The next call of `method` throws `error` (once). */
  failNext(method: string, error: Error): void {
    this.failures.push({ method, error });
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  private gate(method: string, id?: string): void {
    this.calls.push({ method, id });
    if (this.disconnected) throw new GoogleNotConnected();
    const i = this.failures.findIndex((f) => f.method === method);
    if (i >= 0) throw this.failures.splice(i, 1)[0]!.error;
  }

  /** A list that exists in Google (the test's setup, or a list someone made in Tasks). */
  addList(id: string, title: string): TaskListRow {
    const row = { id, title, position: this.lists_.size };
    this.lists_.set(id, row);
    return row;
  }

  removeList(id: string): void {
    this.lists_.delete(id);
  }

  /** A task that someone made in Google at `at`. */
  createAt(listId: string, title: string, at: number, extra: { notes?: string; due?: string | null; completed?: boolean; parent?: string | null } = {}): FTask {
    const t: FTask = {
      id: `g-${++this.seq}`, list_id: listId, title, notes: extra.notes ?? null, due: extra.due ?? null, completed: extra.completed ?? false,
      deleted: false, updated_at: at, position: this.seq, parent: extra.parent ?? null,
    };
    this.tasks.set(t.id, t);
    return t;
  }

  /** An edit made in Google at `at`. */
  editAt(taskId: string, patch: { title?: string; notes?: string | null; due?: string | null; completed?: boolean }, at: number): void {
    const t = this.tasks.get(taskId)!;
    if (patch.title !== undefined) t.title = patch.title;
    if (patch.notes !== undefined) t.notes = patch.notes;
    if (patch.due !== undefined) t.due = patch.due;
    if (patch.completed !== undefined) t.completed = patch.completed;
    t.updated_at = at;
  }

  /** The task is made a subtask of `parent` (null = top level) in Google at `at`. */
  reparentAt(taskId: string, parent: string | null, at: number): void {
    const t = this.tasks.get(taskId)!;
    t.parent = parent;
    t.updated_at = at;
  }

  /** Removed in Google at `at`: a tombstone in the change feed. */
  removeAt(taskId: string, at: number): void {
    const t = this.tasks.get(taskId)!;
    t.deleted = true;
    t.updated_at = at;
  }

  /** The live tasks of a list (for assertions). */
  live(listId: string): FTask[] {
    return [...this.tasks.values()].filter((t) => t.list_id === listId && !t.deleted).sort((a, b) => a.position - b.position);
  }

  private change(t: FTask): TaskChange {
    return {
      id: t.id, title: t.title, notes: t.notes, due: t.due, completed: t.completed, deleted: t.deleted, cleared: false,
      updated_at: t.updated_at, position: t.position, parent: t.parent,
    };
  }

  async lists(): Promise<TaskListRow[]> {
    this.gate('lists');
    return [...this.lists_.values()];
  }

  async createList(title: string): Promise<TaskListRow> {
    this.gate('createList');
    const id = `gl-${++this.seq}`;
    return this.addList(id, title);
  }

  async createTask(listId: string, input: { title: string; notes?: string; due?: string | null; completed?: boolean; parent?: string | null; previous?: string | null }): Promise<TaskChange> {
    this.gate('createTask');
    const t: FTask = {
      id: `g-${++this.seq}`, list_id: listId, title: input.title, notes: input.notes ?? null, due: input.due ?? null, completed: input.completed ?? false,
      deleted: false, updated_at: this.now(), position: this.seq, parent: null,
    };
    this.tasks.set(t.id, t);
    if (input.parent || input.previous) this.place(t, input.previous ?? null, input.parent ?? null);
    return this.change(t);
  }

  async updateTask(listId: string, taskId: string, patch: { title?: string; notes?: string | null; due?: string | null; completed?: boolean }): Promise<TaskChange | null> {
    this.gate('updateTask', taskId);
    const t = this.tasks.get(taskId);
    if (!t || t.deleted || t.list_id !== listId) return null;
    if (patch.title !== undefined) t.title = patch.title;
    if (patch.notes !== undefined) t.notes = patch.notes;
    if (patch.due !== undefined) t.due = patch.due;
    if (patch.completed !== undefined) t.completed = patch.completed;
    t.updated_at = this.now();
    return this.change(t);
  }

  /** Puts `t` under `parent` after `previous` (a sibling there); positions order one level, as in Google. */
  private place(t: FTask, previous: string | null, parent: string | null): void {
    t.parent = parent;
    const order = this.live(t.list_id).filter((x) => x.id !== t.id && x.parent === parent);
    order.splice(previous ? order.findIndex((x) => x.id === previous) + 1 : 0, 0, t);
    order.forEach((x, i) => (x.position = i));
  }

  async moveTask(listId: string, taskId: string, previousTaskId: string | null, parentTaskId: string | null = null): Promise<TaskChange | null> {
    this.gate('moveTask', taskId);
    const t = this.tasks.get(taskId);
    if (!t || t.deleted || t.list_id !== listId) return null;
    this.place(t, previousTaskId, parentTaskId);
    t.updated_at = this.now();
    return this.change(t);
  }

  async remove(listId: string, taskId: string): Promise<boolean> {
    this.gate('remove', taskId);
    const t = this.tasks.get(taskId);
    if (!t || t.deleted || t.list_id !== listId) return false;
    t.deleted = true;
    t.updated_at = this.now();
    return true;
  }

  async changes(listId: string, since: number | null): Promise<TaskChange[]> {
    this.gate('changes');
    return [...this.tasks.values()]
      .filter((t) => t.list_id === listId && (since === null || t.updated_at >= since))
      .map((t) => this.change(t));
  }

  async items(): Promise<TaskItem[]> {
    throw new Error('items is not used by the list engine');
  }

  async add(): Promise<TaskItem> {
    throw new Error('add is not used by the list engine');
  }

  async update(_l: string, _i: string, _p: PatchTaskRequest): Promise<TaskItem | null> {
    throw new Error('update is not used by the list engine');
  }

  async clearCompleted(): Promise<number> {
    throw new Error('clearCompleted is not used by the list engine');
  }
}
