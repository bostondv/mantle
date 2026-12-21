import type { HouseholdResponse } from '@fd/shared';
import { personStyle } from '@fd/ui';
import { dayOf } from '../../../clock.ts';
import { useQuery } from '../../../data.ts';
import { monthDay } from '../../meals/weeks.ts';
import styles from './view.module.css';

/** "Added by Jamie · Oct 14". An unknown or archived member (or none) leaves just the date. */
export function AddedBy({ by, at, verb = 'Added' }: { by: string | null; at: number; verb?: string }) {
  const members = useQuery<HouseholdResponse>('/api/household', { poll: false }).data.value?.members;
  const m = by ? members?.find((x) => x.id === by) : undefined;
  const date = monthDay(dayOf(at));
  return (
    <p class={styles.added}>
      {m ? <span class={styles.addedDot} style={personStyle(m.color)} aria-hidden="true" /> : null}
      {m ? `${verb} by ${m.name} · ${date}` : `${verb} ${date}`}
    </p>
  );
}
