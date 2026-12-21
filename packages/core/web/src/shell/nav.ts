/** Main sections, in rail order. `nav` matches the route table's `nav` field. */
export const NAV = [
  { id: 'today', icon: 'house', label: 'Today', href: '/' },
  { id: 'calendar', icon: 'calendar', label: 'Calendar', href: '/calendar' },
  { id: 'chores', icon: 'square-check-big', label: 'Chores', href: '/chores' },
  { id: 'lists', icon: 'list', label: 'Lists', href: '/lists' },
  { id: 'meals', icon: 'utensils', label: 'Meals', href: '/meals' },
  { id: 'recipes', icon: 'book-open', label: 'Recipes', href: '/recipes' },
  { id: 'photos', icon: 'image', label: 'Photos', href: '/photos' },
  { id: 'notes', icon: 'sticky-note', label: 'Notes', href: '/notes' },
  { id: 'draw', icon: 'brush', label: 'Draw', href: '/draw/gallery' },
] as const;

/** Phone tab for a route's `nav`: Recipes (and drafts) keep Meals highlighted. */
export const TAB_FOR: Record<string, string> = { today: 'today', calendar: 'calendar', meals: 'meals', recipes: 'meals', lists: 'lists' };

/** Default top-bar title by route nav / path when a screen doesn't call usePageHeader. */
export const TITLES: Record<string, string> = {
  today: 'Today', calendar: 'Calendar', chores: 'Chores', lists: 'Lists', meals: 'Meals', recipes: 'Recipes', photos: 'Photos', notes: 'Notes', draw: 'Drawings', weather: 'Weather', settings: 'Household',
};
