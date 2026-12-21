import type {
  CalendarEvent, CalendarWarning, CreateEventRequest, DraftData, EventScope, PatchEventRequest, PatchTaskRequest,
  TaskItem, WeatherResponse,
} from '@fd/shared';

export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`${what} is not implemented`);
  }
}

/** The app's "now". Inject everywhere instead of calling Date.now() for anything the user sees. */
export interface Clock {
  /** epoch ms */
  now(): number;
  readonly timezone: string;
  /** true when pinned (CLOCK=fixed) */
  readonly fixed: boolean;
}

/**
 * The events of a day range, the member calendars that could not be read (their events are not in `events`, unless
 * they were served from the cache), and when the data is from: `cached_at` is the oldest sync among the calendars read
 * from the cache, or now when every calendar was read live.
 */
export interface CalendarRange {
  events: CalendarEvent[];
  warnings: CalendarWarning[];
  /** epoch ms */
  cached_at: number;
}

/**
 * Written only by the meal calendar sync (meals/calendar-sync.ts): the event's Google colour and its meal key. Stored as
 * Google's colorId and extendedProperties.private.fd_meal; a read event with fd_meal is a meal (kind 'meal').
 */
export interface MealEventMark {
  /** Google colorId, '1' to '11' */
  colorId: string;
  /** '<date>:<meal>' */
  key: string;
}

export interface CalendarProvider {
  /** Events overlapping the inclusive day range [from, to] ('YYYY-MM-DD', house zone), recurrences expanded. */
  listRange(from: string, to: string): Promise<CalendarRange>;
  /**
   * The event a client id names: the stored event (a series master for a repeat), or one occurrence of it when the id has
   * `@<day>` (calendar/ids.ts). `id` is a client event id.
   */
  get(id: string): Promise<CalendarEvent | null>;
  create(input: CreateEventRequest, mark?: MealEventMark): Promise<CalendarEvent>;
  update(id: string, patch: PatchEventRequest, scope?: EventScope, date?: string, mark?: MealEventMark): Promise<CalendarEvent | null>;
  remove(id: string, scope?: EventScope, date?: string): Promise<boolean>;
  /** The members an event can be put on (the family calendar's rule: with a Google family calendar, members with a calendar). */
  bookable(): Promise<string[]>;
}

export interface TaskListRow {
  id: string;
  title: string;
  position: number;
}
/** One task as the change feed reports it, tombstones included (chores/sync.ts reads these). */
export interface TaskChange {
  id: string;
  title: string;
  notes: string | null;
  /** 'YYYY-MM-DD' */
  due: string | null;
  completed: boolean;
  /** removed from the list */
  deleted: boolean;
  /** cleared with "Clear checked" (still completed) */
  cleared: boolean;
  /** epoch ms of the last change */
  updated_at: number;
  /** Google's position in the list (ordering) */
  position: number;
  /** the id of the parent task when this one is a subtask */
  parent?: string | null;
}
export interface TasksProvider {
  lists(): Promise<TaskListRow[]>;
  /** A new Tasks list (lists/syncs.ts "create"). */
  createList(title: string): Promise<TaskListRow>;
  items(listId: string): Promise<TaskItem[]>;
  /** Creates a task and returns it with Google's `updated` (lists/sync.ts echo suppression). */
  createTask(listId: string, input: { title: string; notes?: string; due?: string | null; completed?: boolean; parent?: string | null; previous?: string | null }): Promise<TaskChange>;
  /** Writes the fields given (others are left alone). Null when Google no longer has the task. */
  updateTask(listId: string, taskId: string, patch: { title?: string; notes?: string | null; due?: string | null; completed?: boolean }): Promise<TaskChange | null>;
  /**
   * Moves a task under `parentTaskId` (null = top level), right after `previousTaskId` (a sibling at that level; null = first).
   * Both go together, as Google wants them. Null when Google no longer has the task.
   */
  moveTask(listId: string, taskId: string, previousTaskId: string | null, parentTaskId?: string | null): Promise<TaskChange | null>;
  add(listId: string, input: { title: string; notes?: string; due?: string }): Promise<TaskItem>;
  update(listId: string, itemId: string, patch: PatchTaskRequest): Promise<TaskItem | null>;
  remove(listId: string, itemId: string): Promise<boolean>;
  /** Deletes ticked items ("Clear checked"). Returns how many were removed. */
  clearCompleted(listId: string): Promise<number>;
  /** Every task changed at or after `since` (epoch ms; null = all), including deleted and cleared ones. */
  changes(listId: string, since: number | null): Promise<TaskChange[]>;
}

export interface WeatherProvider {
  get(): Promise<WeatherResponse>;
}

export interface IdentityProvider {
  readonly id: 'mock' | 'google';
  /** The local "Sign in as" buttons. Only the mock provider, and only when ENV=local. */
  allowsDevSignIn(): boolean;
  /** Google: URL to send the browser to (PKCE, state, nonce). Mock: null. */
  authorizeUrl(params: { state: string; nonce: string; codeChallenge: string; redirectUri: string }): string | null;
  /** Google: exchange the code and verify the ID token. Throws if not verified. */
  exchangeCode(params: { code: string; codeVerifier: string; redirectUri: string; nonce: string }): Promise<{ email: string }>;
}

export interface RecipeExtractor {
  fromCaption(text: string, sourceUrl?: string): Promise<DraftData>;
  fromPhoto(bytes: ArrayBuffer, mime: string): Promise<DraftData>;
  /** The text of a document (PDF) as markdown/plain text, for fromCaption. Empty string when it has no text (a scan). Throws on failure. */
  documentText(bytes: ArrayBuffer, mime: string, name: string): Promise<string>;
}

export interface FetchedPage {
  url: string;
  status: number;
  html: string;
}
/** A response read as text, for social posts and oEmbed (any content type). `url` is the final URL after redirects. */
export interface FetchedText {
  url: string;
  status: number;
  contentType: string;
  body: string;
}
export interface TextFetchOptions {
  accept: string;
  userAgent?: string;
  headers?: Record<string, string>;
}
export interface PageFetcher {
  /** Real: http(s) on ports 80/443, 10 s timeout, 2 MB cap, <= 3 redirects (re-checked). */
  fetch(url: string): Promise<FetchedPage>;
  /** The same limits as fetch, with a caller's user agent and headers (meals/social.ts). Throws FetchRefused. */
  fetchText(url: string, opts: TextFetchOptions): Promise<FetchedText>;
}
