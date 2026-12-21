// Pasted text as items: one per line. Lines are trimmed and empty ones dropped. A paste with no line break (or only one line
// left) is not a list: the field takes it as a normal paste.
export const splitLines = (text: string): string[] =>
  text
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** The lines of a paste event when it is several items, else null (the caller leaves the paste to the field). */
export function pastedLines(e: ClipboardEvent): string[] | null {
  const lines = splitLines(e.clipboardData?.getData('text/plain') ?? '');
  return lines.length > 1 ? lines : null;
}
