// Reordering helper for the lists: a copy of an array with one element moved.

/** A copy of `list` with the item at `from` taken out and put back at `to` (the final index). */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}
