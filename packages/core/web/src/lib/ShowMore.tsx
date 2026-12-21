// The end of an incrementally drawn list (see useIncremental): the sentinel the observer watches, and a "Show more" button
// for keyboard and screen-reader users. Renders nothing once everything is drawn.
import { Button } from '@fd/ui';
import type { useIncremental } from './useIncremental.ts';

export function ShowMore({ inc, class: cls }: { inc: ReturnType<typeof useIncremental>; class?: string }) {
  if (!inc.hasMore) return null;
  return (
    <div ref={inc.sentinelRef} class={cls} style={{ display: 'flex', justifyContent: 'center', padding: '12px 0', gridColumn: '1 / -1' }}>
      <Button onClick={inc.more}>Show more</Button>
    </div>
  );
}
