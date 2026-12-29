// The Settings pages: what the index lists, where each page is, and what search finds. A page's code loads when it is opened.
import type { ComponentType } from 'preact';
import type { GoogleStatus, HouseholdResponse, Member } from '@fd/shared';
import { extraSettingsCards } from '../../extensions.ts';

/** What every core page is given. The household and the Google status are read once, by the Settings screen. */
export interface PageProps {
  household: HouseholdResponse;
  /** the signed-in adult; undefined on a frame, where only the pages with `frame` show */
  me: Member | undefined;
  /** a wall frame changing family settings: only the family-safe fields show (the Worker refuses the rest) */
  frame: boolean;
  /** the signed-in adult is the primary member: the family's sync runs on their account */
  isPrimary: boolean;
  primaryName: string;
  /** undefined while it loads, or when it did not load (`statusFailed`) */
  status: GoogleStatus | undefined;
  statusFailed: boolean;
  /** the signed-in adult's Google: undefined while it loads */
  connected: boolean | undefined;
  /** lists, chores and meals can sync: Google is connected, or this is a local run with the mock */
  canSync: boolean | undefined;
}

export type PageLoader = () => Promise<{ default: ComponentType<PageProps> }>;

export interface Page {
  path: string;
  title: string;
  /** the page its back button opens, when that is not the index */
  parent?: string;
  load: PageLoader;
  /** what search finds here, by the names people use */
  finds: string[];
  /** only where this server has Google (GoogleStatus.available) */
  google?: boolean;
  /** what a demo household cannot do (worker demo/refuse.ts): true hides the page, a list hides those finds */
  noDemo?: true | string[];
  /** what a wall frame gets of this page while family settings are allowed: true is all its finds, a list is what it finds there */
  frame?: true | string[];
  /** a frame's or kid phone's own page: an adult has no such page */
  frameOnly?: boolean;
}

/** Who Settings is for: an adult; a wall frame allowed the family settings; a frame or kid's phone with its own settings only. */
export type Viewer = 'adult' | 'frame' | 'own';

export const PAGES: Page[] = [
  { path: '/settings/profile', title: 'Profile', load: () => import('./pages/Profile.tsx'), finds: ['Your name', 'Your colour', 'Leave the household'] },
  { path: '/settings/sync', noDemo: true, title: 'Sync', load: () => import('./pages/Sync.tsx'), finds: ['Your calendar', 'Family calendar', 'My chores sync', 'Up-for-grabs chores sync', 'Calendar links (school, sports, Outlook, Apple)'] },
  { path: '/settings/sync/google', noDemo: true, title: 'Google', parent: '/settings/sync', load: () => import('./pages/Google.tsx'), finds: ['Google account', 'Connect Google', 'Disconnect Google'], google: true },
  { path: '/settings/sync/lists', noDemo: true, title: 'Lists you sync', parent: '/settings/sync', load: () => import('./pages/SyncLists.tsx'), finds: ['Lists sync', 'Google Tasks'] },
  { path: '/settings/apps', noDemo: true, title: 'Connected apps', load: () => import('./pages/Apps.tsx'), finds: ['Assistants (Claude, ChatGPT, MCP)'] },
  { path: '/settings/apps/assistant', noDemo: true, title: 'Connect an assistant', parent: '/settings/apps', load: () => import('./pages/Assistant.tsx'), finds: ['Access tokens', 'Server URL'] },
  { path: '/settings/apps/iphone', noDemo: true, title: 'Recipes from your iPhone', parent: '/settings/apps', load: () => import('./pages/Iphone.tsx'), finds: ['Recipe Shortcut', 'Import token'] },
  { path: '/settings/notifications', noDemo: true, title: 'Notifications', load: () => import('./NotificationsPage.tsx'), finds: ['Push notifications', 'Leave soon reminders', 'Chore reminders', 'Meal prep alerts', 'List notifications'] },
  { path: '/settings/people', noDemo: ['Invitations'], title: 'People', frame: ['Names, colours and birthdays', 'Add a kid'], load: () => import('./pages/People.tsx'), finds: ['Members, birthdays and stars', 'Invitations', 'Primary member'] },
  { path: '/settings/family', noDemo: ['Weather place'], title: 'Family details', frame: true, load: () => import('./pages/Family.tsx'), finds: ['Family name', 'Time zone', 'Weather place'] },
  { path: '/settings/navigation', title: 'Navigation', frame: true, load: () => import('./pages/Navigation.tsx'), finds: ['Side bar order', 'Hide sections'] },
  { path: '/settings/meals', title: 'Meals and groceries', frame: true, load: () => import('./pages/Meals.tsx'), finds: ['Meal times', 'Meals on the calendar', 'Grocery list'] },
  { path: '/settings/meals/pantry', title: 'Pantry staples', frame: true, parent: '/settings/meals', load: () => import('./pages/Pantry.tsx'), finds: ['Pantry staples'] },
  { path: '/settings/devices', noDemo: ['Pair a frame or tablet'], title: 'Devices', load: () => import('./pages/Devices.tsx'), finds: ['This device’s name', 'Signed-in devices', 'Pair a frame or tablet', 'Allow family settings on frames'] },
  { path: '/settings/data', noDemo: ['Backups', 'Export everything'], title: 'Data', load: () => import('./pages/Data.tsx'), finds: ['Backups', 'Export everything', 'Recent changes'] },
  { path: '/settings/frame', title: 'This frame', frameOnly: true, load: () => import('./pages/Frame.tsx') as ReturnType<PageLoader>, finds: ['Device name', 'Screensaver', 'Dim the screen', 'Screen off', 'Sleep schedule', 'Brightness', 'Unpair this frame'] },
];

/** Whether this viewer has the page. */
export const shows = (p: Page, viewer: Viewer): boolean => (viewer === 'adult' ? !p.frameOnly : !!p.frameOnly || (viewer === 'frame' && !!p.frame));

export const pageAt = (path: string): Page | undefined => PAGES.find((p) => p.path === path);
export const cardPath = (id: string) => `/settings/${id}`;

/** A page's place in the index: its own row, or its parent's. */
export const rowOf = (path: string): string => pageAt(path)?.parent ?? path;

export interface Hit {
  label: string;
  page: string;
  path: string;
}

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

/** Settings whose name, or whose page's name, holds every word of `query`. The product's pages are searched too. */
export function findSettings(query: string, hasGoogle: boolean, isDemo = false, viewer: Viewer = 'adult'): Hit[] {
  const wanted = words(query);
  if (!wanted.length) return [];
  const all: Hit[] = PAGES.filter((p) => shows(p, viewer) && (hasGoogle || !p.google) && !(isDemo && p.noDemo === true)).flatMap((p) => (viewer !== 'adult' && Array.isArray(p.frame) ? p.frame : p.finds).filter((f) => !(isDemo && p.noDemo !== true && p.noDemo?.includes(f))).map((label) => ({ label, page: p.title, path: p.path })));
  // the product's pages are about its account, which a demo has none of
  for (const c of isDemo || viewer !== 'adult' ? [] : extraSettingsCards()) for (const label of [c.label, ...(c.keywords ?? [])]) all.push({ label, page: c.label, path: cardPath(c.id) });
  return all.filter((h) => {
    const text = `${h.label} ${h.page}`.toLowerCase();
    return wanted.every((w) => text.includes(w));
  });
}
