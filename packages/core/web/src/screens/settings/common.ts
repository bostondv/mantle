// Shared by the Settings pages: cache keys, the saves, the Google pickers' queries, the error messages and small formatters.
import { useEffect } from 'preact/hooks';
import type { BindListRequest, GoogleCalendarsResponse, GoogleTaskListsResponse, HouseholdResponse, McpScope, Member, MySyncsResponse, PatchHouseholdRequest, PatchMemberRequest } from '@fd/shared';
import { toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { LIMIT_MESSAGE } from '../../extensions.ts';
import { session } from '../../layout.ts';
import { mutate, peek, refresh, setData, useQuery, type Query } from '../../data.ts';

export const HOUSEHOLD = '/api/household';
export const LOG = '/api/household/log?limit=20';
export const INVITES = '/api/household/invites';
export const SUBSCRIPTIONS = '/api/calendar/subscriptions';
export const STATUS = '/api/google/status';
export const LISTS = '/api/lists';
export const MY_SYNCS = '/api/me/syncs';
export const DEVICES = '/api/devices';
export const PANTRY = '/api/pantry';
export const MCP_TOKENS = '/api/me/mcp-tokens';
export const IMPORT_TOKEN = '/api/me/import-token';
export const CALENDARS = '/api/google/calendars';
export const TASKLISTS = '/api/google/tasklists';
/** An adult's calendars: the primary may list another adult's (Household, for a kid's calendar). */
export const calendarsOf = (member: string) => `${CALENDARS}?member=${encodeURIComponent(member)}`;

/** Every IANA zone the browser knows, with the household's own zone always present. */
export const ZONES: string[] =
  (Intl as unknown as { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf?.('timeZone') ?? ['America/Toronto'];

/** A calendar id as text when Google does not name it: the local mock's ids as they are, Google's long ids shortened. */
export function calendarText(id: string): string {
  if (id.startsWith('mock-')) return id;
  const short = id.replace(/@group\.calendar\.google\.com$/, '');
  return short.length > 28 ? `${short.slice(0, 27)}…` : short;
}

/** A calendar's title in the connected account, else its id as text. */
export function calendarName(id: string, list: GoogleCalendarsResponse['calendars'] | undefined): string {
  return list?.find((c) => c.id === id)?.title ?? calendarText(id);
}

/** An adult can change the household: a member with an email who is not a kid. */
export const isAdult = (m: Member | undefined): m is Member => !!m && !m.kid && !!m.email;

const MESSAGES: Record<string, string> = {
  forbidden: 'Only the primary member can change that. Ask them on their phone.',
  primary_member: 'Transfer the primary role first.',
  transfer_first: 'Transfer the primary role to another adult before you leave.',
  last_adult: 'You are the last adult who can sign in, so that change is not allowed.',
  email_taken: 'Another member already has that email.',
  email_in_use: 'That email already belongs to another family.',
  has_email: 'That person already has an email.',
  grocery_list: 'Pick another grocery list first.',
  not_connected: 'Connect Google first.',
  list_in_use: 'That Google list already syncs with another list or chore sync.',
  rate_limited: 'A backup ran in the last 10 minutes. Try again shortly.',
  not_found: 'That is no longer there. Refresh and try again.',
  invalid_request: 'Check the details and try again.',
  plan_limit: LIMIT_MESSAGE,
};

/** What a failed calendar read says, by the short code the Worker keeps (routes/subscriptions.ts). Never the address. */
const LINK_PROBLEMS: Record<string, string> = {
  refused: 'The calendar refused the connection.',
  dns: 'That address doesn’t lead to a server.',
  redirects: 'The link redirects too many times.',
  timeout: 'The calendar took too long to answer.',
  unreachable: 'Couldn’t reach the calendar.',
  too_large: 'The calendar is too big to read.',
  not_a_calendar: 'That link isn’t a calendar.',
  unreadable: 'Couldn’t read the events in that calendar.',
};

export function linkProblem(code: string): string {
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return `The calendar answered ${http[1]}.`;
  return LINK_PROBLEMS[code] ?? 'Couldn’t read that calendar.';
}

export const FAILED = 'Couldn’t save. Check the details and try again.';

/**
 * The message for a failed write: the message for the Worker's code when there is one, else the sentence the Worker
 * wrote for this refusal (a subscription address that is not a web address says why), else a general line.
 */
export function failure(err: unknown): string {
  // a frame is refused when an adult has switched family settings off since it last read the household
  if (err instanceof ApiError && err.code === 'forbidden' && session.value?.role === 'frame') return 'Family settings on frames are turned off.';
  if (err instanceof ApiError) return MESSAGES[err.code] ?? (typeof err.detail?.message === 'string' ? err.detail.message : FAILED);
  return FAILED;
}

/** Refreshes what a household write changes: the household, the change log and the Google status. */
export const reloadHousehold = () => Promise.all([refresh(HOUSEHOLD), refresh(LOG), refresh(STATUS)]);

/**
 * A Google picker's list, read once per Settings visit. Nothing is fetched until Google is connected (`connected` undefined:
 * still loading). Every picker that reads the same path shares this cache entry.
 */
export function useGoogleQuery<T>(path: string, connected: boolean | undefined): Query<T | undefined> {
  const q = useQuery<T | undefined>(path, {
    poll: false,
    fetcher: () => (connected ? api.getData<T>(path) : Promise.resolve(undefined)),
  });
  useEffect(() => {
    if (connected) void q.refresh();
  }, [connected]);
  return q;
}

export const useCalendars = (connected: boolean | undefined) => useGoogleQuery<GoogleCalendarsResponse>(CALENDARS, connected);
export const useTasklists = (connected: boolean | undefined) => useGoogleQuery<GoogleTaskListsResponse>(TASKLISTS, connected);

/** What is saved and not yet answered: the household before the first of them, and how they went. */
let batch: { base: HouseholdResponse | undefined; open: number; saved: boolean; failed: boolean } | null = null;
let queue: Promise<unknown> = Promise.resolve();

/**
 * Saves a change to the household as it is made. The screen shows it at once; the requests go one after another, so quick changes land in
 * the order they were made; when the last one is answered the household is read again (a refused change goes back to what it was).
 * Answers whether it was saved, and says so.
 */
async function save(change: (h: HouseholdResponse) => HouseholdResponse, request: () => Promise<unknown>, done: string): Promise<boolean> {
  const cur = peek<HouseholdResponse>(HOUSEHOLD);
  const mine = (batch ??= { base: cur, open: 0, saved: false, failed: false });
  mine.open++;
  if (cur) setData(HOUSEHOLD, change(cur));
  const run = queue.then(() => mutate({ request, invalidate: [] }));
  queue = run.catch(() => undefined);
  let ok = true;
  try {
    await run;
    mine.saved = true;
    toast(done);
  } catch (err) {
    ok = false;
    mine.failed = true;
    toast(failure(err), { kind: 'error' });
  }
  if (--mine.open === 0) {
    batch = null;
    // setData also marks any read that began before this answer as stale, so the one below is the household as saved
    const shown = mine.failed && !mine.saved ? mine.base : peek<HouseholdResponse>(HOUSEHOLD);
    if (shown) setData(HOUSEHOLD, shown);
    void reloadHousehold();
  }
  return ok;
}

/** Saves household settings. `shown` is how the change looks in the household, for the settings whose names differ from the request's. */
export const saveHousehold = (body: PatchHouseholdRequest, shown: Partial<HouseholdResponse>, done: string) =>
  save((h) => ({ ...h, ...shown }), () => api.patch(HOUSEHOLD, body), done);

/** Saves a member's own fields. */
export const saveMember = (id: string, body: PatchMemberRequest & { calendar_owner?: string | null }, done: string) =>
  save(
    (h) => ({ ...h, members: h.members.map((m) => (m.id === id ? ({ ...m, ...body } as Member) : m)) }),
    () => api.patch(`/api/household/members/${encodeURIComponent(id)}`, body),
    done,
  );

/** A pending invitation: a new adult's name, or the listed member it is for, and when it ends. Never the link. */
export interface PendingInvite {
  id: string;
  member_id: string;
  new_member: boolean;
  name: string | null;
  created_at: number;
  expires_at: number;
}

export interface PendingInvites {
  invites: PendingInvite[];
}

export interface Choice {
  value: string;
  label: string;
}

/** Where something syncs to: "Don't sync", then each provider's places. An unknown current place keeps a row, so the choice is not lost. */
export function places(value: string, none: string | null, rows: Choice[], unknown: string): Choice[] {
  const options = none === null ? rows.slice() : [{ value: '', label: none }, ...rows];
  if (value && !options.some((o) => o.value === value)) options.push({ value, label: unknown });
  return options;
}

/** The names of a connected account's calendars and task lists carry their provider, so another provider's sit beside them. */
export const calendarChoices = (r: GoogleCalendarsResponse | undefined): Choice[] => (r?.calendars ?? []).map((c) => ({ value: c.id, label: `${c.title} (Google)` }));
export const taskChoices = (r: GoogleTaskListsResponse | undefined): Choice[] => (r?.tasklists ?? []).map((t) => ({ value: t.id, label: `${t.title} (Google)` }));

/** "Make a new list there", as a picker's value. */
export const NEW_LIST = '__new';
export const NEW_LIST_CHOICE: Choice = { value: NEW_LIST, label: 'New list (Google)' };
export const toBind = (id: string): BindListRequest => (id === NEW_LIST ? { create: true } : { google_list_id: id });

/** Changes one of the signed-in adult's own syncs: shown at once, put back when it is refused. Not retried, since it can make a list. */
export async function saveSync(change: (s: MySyncsResponse) => MySyncsResponse, request: () => Promise<unknown>, done: string): Promise<void> {
  const before = peek<MySyncsResponse>(MY_SYNCS);
  if (before) setData(MY_SYNCS, change(before));
  try {
    await request();
    toast(done);
  } catch (err) {
    if (before) setData(MY_SYNCS, before);
    toast(failure(err), { kind: 'error' });
  }
  await Promise.all([refresh(MY_SYNCS), refresh(TASKLISTS)]);
}

/** What an assistant may do. */
export const SCOPES: Record<McpScope, string> = { read: 'Read only', read_write: 'Read, add and change' };

export async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Couldn’t copy. Select the text and copy it.', { kind: 'error' });
  }
}

/** Results the Google callback puts in the URL (/settings/sync?google=...). */
export const GOOGLE_RESULTS: Record<string, { text: string; error?: boolean }> = {
  connected: { text: 'Google connected' },
  denied: { text: 'Google connection cancelled' },
  error: { text: 'Couldn’t connect Google', error: true },
};
