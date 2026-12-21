import { useState } from 'preact/hooks';
import type { HouseholdResponse } from '@fd/shared';
import { WhoIsAdding } from '@fd/ui';
import { useQuery } from '../data.ts';
import { session, useIsFrame } from '../layout.ts';

/**
 * "Who's adding?" row for Add sheets. Renders nothing unless the session is a frame (a phone knows who is
 * signed in). `value`/`onChange` hold a member id or null (= the frame itself). Use `useWhoIsAdding()` for state.
 *
 *   const [who, setWho] = useWhoIsAdding();   // default: the signed-in member (null on a frame)
 *   <WhoIsAddingRow value={who} onChange={setWho} />   // send `who` as the author (added_by) if your API takes one
 */
export function WhoIsAddingRow({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const frame = useIsFrame();
  const q = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const members = q.data.value?.members;
  if (!frame || !members) return null;
  return <WhoIsAdding members={members} value={value} onChange={onChange} deviceName={session.value?.device_name} />;
}

/** State for WhoIsAddingRow: starts as the signed-in member (null on a frame, where nobody is signed in). */
export function useWhoIsAdding(): [string | null, (id: string | null) => void] {
  return useState<string | null>(session.value?.member_id ?? null);
}
