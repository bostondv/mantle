import type { PatchTaskRequest, TaskItem } from '@fd/shared';
import { gapi, gpaginate, seg } from '../google/api.ts';
import type { Connection, GoogleEnv } from '../google/store.ts';
import type { TaskChange, TaskListRow, TasksProvider } from './types.ts';

const BASE = 'https://www.googleapis.com/tasks/v1';

interface GTask {
  id: string;
  title?: string;
  notes?: string;
  /** RFC 3339 at midnight UTC: only the date is meaningful */
  due?: string;
  status?: 'needsAction' | 'completed';
  /** zero-padded digits: sorts as a string, and Number() gives the order */
  position?: string;
  /** set on tasks cleared by "Clear checked" */
  hidden?: boolean;
  deleted?: boolean;
  /** RFC 3339: the last change to the task */
  updated?: string;
  /** the id of the parent task (Google has one level of subtasks) */
  parent?: string;
}

interface GTaskList {
  id: string;
  title: string;
}

/** Google's due is a date at midnight UTC; write it the same way. */
const dueOf = (due: string | null | undefined) => (due ? due.slice(0, 10) : null);
const toDue = (day: string) => `${day}T00:00:00.000Z`;

const toItem = (listId: string, t: GTask): TaskItem => ({
  id: t.id,
  list_id: listId,
  title: t.title ?? '',
  notes: t.notes || null,
  due: dueOf(t.due),
  completed: t.status === 'completed',
  position: Number(t.position) || 0,
});

const toChange = (t: GTask): TaskChange => ({
  id: t.id,
  title: t.title ?? '',
  notes: t.notes || null,
  due: dueOf(t.due),
  completed: t.status === 'completed',
  deleted: t.deleted === true,
  cleared: t.hidden === true,
  updated_at: Date.parse(t.updated ?? '') || 0,
  position: Number(t.position) || 0,
  ...(t.parent ? { parent: t.parent } : {}),
});

/** The `parent` and `previous` query of tasks.insert / tasks.move (always together; neither when both are empty). */
const placement = (parent: string | null | undefined, previous: string | null | undefined): string => {
  const q = [parent ? `parent=${encodeURIComponent(parent)}` : '', previous ? `previous=${encodeURIComponent(previous)}` : ''].filter(Boolean).join('&');
  return q ? `?${q}` : '';
};

/** Tasks shown to the household: cleared (hidden) and deleted ones are gone from the list. */
const visible = (t: GTask) => !t.hidden && !t.deleted;

/**
 * Google Tasks as the TasksProvider. Lists are flat; ticked items go last, as the screens expect. `conn` is the
 * connection the lists belong to: the primary's for the household's chores mirror, an adult's for their lists and
 * "My chores" (lists/sync.ts, chores/member-sync.ts).
 */
export class GoogleTasksProvider implements TasksProvider {
  constructor(
    private env: GoogleEnv,
    private conn: Connection,
  ) {}

  async lists(): Promise<TaskListRow[]> {
    const rows = await gpaginate<GTaskList>(this.env, this.conn, 'tasks', `${BASE}/users/@me/lists`, { maxResults: '100' });
    return rows.map((l, i) => ({ id: l.id, title: l.title, position: i }));
  }

  async createList(title: string): Promise<TaskListRow> {
    const { data } = await gapi<GTaskList>(this.env, this.conn, {
      service: 'tasks',
      method: 'POST',
      url: `${BASE}/users/@me/lists`,
      body: { title },
    });
    return { id: data!.id, title: data!.title, position: 0 };
  }

  /** showCompleted + showHidden so every ticked item is read; cleared ones are then dropped by `visible`. */
  private async rawItems(listId: string): Promise<GTask[]> {
    return gpaginate<GTask>(this.env, this.conn, 'tasks', `${BASE}/lists/${seg(listId)}/tasks`, {
      showCompleted: 'true',
      showHidden: 'true',
      maxResults: '100',
    });
  }

  async items(listId: string): Promise<TaskItem[]> {
    const items = (await this.rawItems(listId)).filter(visible).map((t) => toItem(listId, t));
    return items.sort((a, b) => Number(a.completed) - Number(b.completed) || a.position - b.position);
  }

  /** `parent` and `previous` go together: the task is made under that parent, right after that sibling (none = first). */
  async createTask(listId: string, input: { title: string; notes?: string; due?: string | null; completed?: boolean; parent?: string | null; previous?: string | null }): Promise<TaskChange> {
    const { data } = await gapi<GTask>(this.env, this.conn, {
      service: 'tasks',
      method: 'POST',
      url: `${BASE}/lists/${seg(listId)}/tasks${placement(input.parent, input.previous)}`,
      body: { title: input.title, notes: input.notes, due: input.due ? toDue(input.due) : undefined, status: input.completed ? 'completed' : 'needsAction' },
    });
    return toChange(data!);
  }

  async updateTask(listId: string, taskId: string, patch: { title?: string; notes?: string | null; due?: string | null; completed?: boolean }): Promise<TaskChange | null> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.notes !== undefined) body.notes = patch.notes ?? '';
    if (patch.due !== undefined) body.due = patch.due ? toDue(patch.due) : null;
    // Google sets the completed time itself when the status changes
    if (patch.completed !== undefined) body.status = patch.completed ? 'completed' : 'needsAction';
    const { data } = await gapi<GTask>(this.env, this.conn, {
      service: 'tasks',
      method: 'PATCH',
      url: `${BASE}/lists/${seg(listId)}/tasks/${seg(taskId)}`,
      body,
      allow: [404],
    });
    return data ? toChange(data) : null;
  }

  /** tasks.move: under `parent` (without it the task is top level), after `previous` (without it the task becomes the first). */
  async moveTask(listId: string, taskId: string, previousTaskId: string | null, parentTaskId: string | null = null): Promise<TaskChange | null> {
    const { data } = await gapi<GTask>(this.env, this.conn, {
      service: 'tasks',
      method: 'POST',
      url: `${BASE}/lists/${seg(listId)}/tasks/${seg(taskId)}/move${placement(parentTaskId, previousTaskId)}`,
      allow: [404],
    });
    return data ? toChange(data) : null;
  }

  async add(listId: string, input: { title: string; notes?: string; due?: string }): Promise<TaskItem> {
    const { data } = await gapi<GTask>(this.env, this.conn, {
      service: 'tasks',
      method: 'POST',
      url: `${BASE}/lists/${seg(listId)}/tasks`,
      body: { title: input.title, notes: input.notes, due: input.due ? toDue(input.due) : undefined },
    });
    return toItem(listId, data!);
  }

  async update(listId: string, itemId: string, patch: PatchTaskRequest): Promise<TaskItem | null> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.notes !== undefined) body.notes = patch.notes ?? '';
    if (patch.due !== undefined) body.due = patch.due ? toDue(patch.due) : null;
    // Google sets the completed time itself when the status changes
    if (patch.completed !== undefined) body.status = patch.completed ? 'completed' : 'needsAction';
    const { data } = await gapi<GTask>(this.env, this.conn, {
      service: 'tasks',
      method: 'PATCH',
      url: `${BASE}/lists/${seg(listId)}/tasks/${seg(itemId)}`,
      body,
      allow: [404],
    });
    return data ? toItem(listId, data) : null;
  }

  async remove(listId: string, itemId: string): Promise<boolean> {
    const { status } = await gapi(this.env, this.conn, {
      service: 'tasks',
      method: 'DELETE',
      url: `${BASE}/lists/${seg(listId)}/tasks/${seg(itemId)}`,
      allow: [404],
    });
    return status !== 404;
  }

  /** showDeleted + showHidden + updatedMin: the change feed (tombstones included). */
  async changes(listId: string, since: number | null): Promise<TaskChange[]> {
    const params: Record<string, string> = { showCompleted: 'true', showHidden: 'true', showDeleted: 'true', maxResults: '100' };
    if (since !== null) params.updatedMin = new Date(since).toISOString();
    const rows = await gpaginate<GTask>(this.env, this.conn, 'tasks', `${BASE}/lists/${seg(listId)}/tasks`, params);
    return rows.map(toChange);
  }

  /** tasks.clear returns nothing, so the count comes from a read taken just before it. */
  async clearCompleted(listId: string): Promise<number> {
    const removed = (await this.rawItems(listId)).filter((t) => visible(t) && t.status === 'completed').length;
    if (removed > 0) await gapi(this.env, this.conn, { service: 'tasks', method: 'POST', url: `${BASE}/lists/${seg(listId)}/clear` });
    return removed;
  }
}
