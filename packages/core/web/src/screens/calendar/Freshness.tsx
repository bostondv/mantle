// How fresh calendar data is: the strip for calendars that did not load (a family calendar shown from its last sync says
// so), and "Updated N min ago" once the data is over 10 minutes old (Worker reads come from a cache synced every 5
// minutes; cached_at is the oldest sync used).
import { IconButton } from '@fd/ui';
import type { CalendarWarning } from '@fd/shared';
import { now } from '../../clock.ts';
import { dismissWarnings, visibleWarnings } from './cal.ts';
import styles from './Freshness.module.css';

/** Older than this, the note says when the data was last synced. */
const STALE_MS = 10 * 60_000;

/**
 * A calendar that could not be loaded: a member's events are left out, the family's are shown from its last sync (with
 * "Showing events from N min ago"). Dismissed with x.
 */
export function CalWarnings({ warnings }: { warnings?: CalendarWarning[] }) {
  const shown = visibleWarnings(warnings);
  if (!shown.length) return null;
  return (
    <div class={styles.warn} role="status">
      <div>
        {shown.map((w) => (
          <p key={w.family ? 'family' : w.calendar_member}>{w.cached_at !== undefined ? `Showing events from ${agoLabel(w.cached_at)} — ${w.message}` : w.message}</p>
        ))}
      </div>
      <IconButton icon="x" aria-label="Dismiss" onClick={() => dismissWarnings(shown)} />
    </div>
  );
}

/** "12 min" or "2 hr" for an age since `at`, at least a minute. */
function agoLabel(at: number): string {
  const mins = Math.max(1, Math.floor((now() - at) / 60_000));
  return mins < 60 ? `${mins} min ago` : `${Math.floor(mins / 60)} hr ago`;
}

/** "Updated 12 min ago" (or "Updated 2 hr ago") when `cachedAt` is more than 10 minutes old; nothing when fresh or unknown. */
export function UpdatedNote({ cachedAt }: { cachedAt?: number }) {
  if (cachedAt === undefined) return null;
  if (now() - cachedAt < STALE_MS) return null;
  return <p class={styles.updated}>Updated {agoLabel(cachedAt)}</p>;
}
