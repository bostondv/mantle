// Shared by the Settings sections: cache keys, the Google pickers' queries, the error messages and small formatters.
import { useEffect } from 'preact/hooks';
import type { GoogleCalendarsResponse, GoogleTaskListsResponse, Member } from '@fd/shared';
import { api, ApiError } from '../../api.ts';
import { LIMIT_MESSAGE } from '../../extensions.ts';
import { refresh, useQuery, type Query } from '../../data.ts';

export const HOUSEHOLD = '/api/household';
export const LOG = '/api/household/log?limit=20';
export const INVITES = '/api/household/invites';
export const SUBSCRIPTIONS = '/api/calendar/subscriptions';
export const STATUS = '/api/google/status';
export const LISTS = '/api/lists';
export const MY_SYNCS = '/api/me/syncs';
export const DEVICES = '/api/devices';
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

/** Options for a picker: a first (blank) choice, the rows, and the current value even when it is not in the rows. */
export function withCurrent(value: string, first: { value: string; label: string } | null, rows: { value: string; label: string }[]) {
  const options = first ? [first, ...rows] : rows.slice();
  if (value && !options.some((o) => o.value === value)) options.push({ value, label: value });
  return options;
}

/** Results the Google callback puts in the URL (/settings?google=...). */
export const GOOGLE_RESULTS: Record<string, { text: string; error?: boolean }> = {
  connected: { text: 'Google connected' },
  denied: { text: 'Google connection cancelled' },
  error: { text: 'Couldn’t connect Google', error: true },
};
