import type { HouseholdResponse, NavId, NavSettings } from '@fd/shared';
import { useQuery } from '../data.ts';

interface NavItem {
  id: NavId;
  icon: string;
  label: string;
  href: string;
}

/** Main sections, in the app's own order; a family moves and hides them in Settings > Navigation. `id` matches the route table's `nav` field. */
export const NAV: NavItem[] = [
  { id: 'calendar', icon: 'calendar', label: 'Calendar', href: '/calendar' },
  { id: 'lists', icon: 'list', label: 'Lists', href: '/lists' },
  { id: 'meals', icon: 'utensils', label: 'Meals', href: '/meals' },
  { id: 'chores', icon: 'square-check-big', label: 'Chores', href: '/chores' },
  { id: 'recipes', icon: 'book-open', label: 'Recipes', href: '/recipes' },
  { id: 'photos', icon: 'image', label: 'Photos', href: '/photos' },
  { id: 'notes', icon: 'sticky-note', label: 'Notes', href: '/notes' },
  { id: 'draw', icon: 'brush', label: 'Draw', href: '/draw/gallery' },
];

/** Every section in the family's order (hidden ones too). A section the saved order does not name goes last. */
export function orderedNav(nav: NavSettings | undefined): NavItem[] {
  if (!nav) return NAV;
  const at = (n: NavItem) => {
    const i = nav.order.indexOf(n.id);
    return i < 0 ? nav.order.length : i;
  };
  return [...NAV].sort((a, b) => at(a) - at(b));
}

/** The last side bar seen on this device, so it is drawn right before the household has loaded. */
const SAVED = 'fd.nav';
function savedNav(): NavSettings | undefined {
  try {
    return (JSON.parse(localStorage.getItem(SAVED) ?? 'null') as NavSettings | null) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The sections to show, in order. Polls the household, so a change made on a phone reaches the wall frame. */
export function useNav(): NavItem[] {
  const household = useQuery<HouseholdResponse>('/api/household').data.value;
  if (household) {
    try {
      localStorage.setItem(SAVED, JSON.stringify(household.nav ?? null));
    } catch {
      /* private mode */
    }
  }
  const nav = household ? household.nav : savedNav();
  return orderedNav(nav).filter((n) => !nav?.hidden.includes(n.id));
}

/** Phone tab for a route's `nav`: Recipes (and drafts) keep Meals highlighted. */
export const TAB_FOR: Record<string, string> = { today: 'today', calendar: 'calendar', meals: 'meals', recipes: 'meals', lists: 'lists' };

/** Default top-bar title by route nav / path when a screen doesn't call usePageHeader. */
export const TITLES: Record<string, string> = {
  today: 'Today', calendar: 'Calendar', chores: 'Chores', lists: 'Lists', meals: 'Meals', recipes: 'Recipes', photos: 'Photos', notes: 'Notes', draw: 'Drawings', weather: 'Weather', settings: 'Settings',
};
