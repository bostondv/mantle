// The calendar view last used on this device: /calendar opens it (schedule until one is chosen). A URL that names a view wins.
const KEY = 'fd.calendar.view';
const VIEWS = ['day', 'week', 'month', 'schedule'] as const;
type V = (typeof VIEWS)[number];

export function lastCalendarView(): V {
  try {
    const v = localStorage.getItem(KEY);
    return VIEWS.find((x) => x === v) ?? 'schedule';
  } catch {
    return 'schedule';
  }
}

export function rememberCalendarView(view: V): void {
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // no storage: the choice lasts this visit only
  }
}
