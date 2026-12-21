// A busy day on a small surface: list what is on now and next first, pad with the latest finished items when there is room,
// and report how many were left out (the screen shows "+N more" that opens the day). Items are in time order.
export function agendaWindow<T>(items: T[], finished: (item: T) => boolean, cap: number): { shown: T[]; hidden: number } {
  if (items.length <= cap) return { shown: items, hidden: 0 };
  const firstUp = items.findIndex((x) => !finished(x));
  const from = firstUp < 0 ? items.length : firstUp;
  const upcoming = items.slice(from, from + cap);
  const past = items.slice(Math.max(0, from - (cap - upcoming.length)), from);
  const shown = [...past, ...upcoming];
  return { shown, hidden: items.length - shown.length };
}
