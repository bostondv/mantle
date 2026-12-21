import { Skeleton } from '@fd/ui';
import styles from './Lists.module.css';

/** Skeleton rows as tall as the loaded ones, so nothing shifts when the data arrives. */
export function RowsSkeleton() {
  return (
    <div class={styles.skeletonRows} aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} class={styles.skeletonRow}>
          <Skeleton width={30} height={30} radius={15} />
          <Skeleton height={20} width={`${72 - i * 14}%`} />
        </div>
      ))}
    </div>
  );
}
