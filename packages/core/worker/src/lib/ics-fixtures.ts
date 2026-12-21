// The fixture calendars a local subscription points at (fixtures/ics/), read as text at build time the way providers/mock-misc.ts
// reads its fixtures. ENV=local only: lib/safe-fetch.ts serves them in process for a subscription's local mock address, and
// routes/test.ts serves the same files over HTTP for a browser.
const FILES = new Map(
  Object.entries(import.meta.glob('../../../../../fixtures/ics/*.ics', { query: '?raw', import: 'default', eager: true }) as Record<string, string>).map(
    ([path, text]) => [path.slice(path.lastIndexOf('/') + 1), text] as const,
  ),
);

/** The text of a fixture calendar by its file name (`school.ics`), or undefined. */
export const icsFixture = (name: string): string | undefined => FILES.get(name);
