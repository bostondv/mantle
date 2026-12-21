import type { HeadsUpItem } from '@fd/shared';
import { Icon } from '@fd/ui';
import styles from './view.module.css';

/** "Heads up" above the ingredients: advance prep with a clock icon. Always shown when the recipe has any. */
export function HeadsUp({ items }: { items: HeadsUpItem[] }) {
  if (!items.length) return null;
  return (
    <section class={styles.headsUp} aria-label="Heads up">
      <h3>Heads up</h3>
      <ul>
        {items.map((it) => (
          <li key={it.text}>
            <Icon name="alarm-clock" />
            <span>{it.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
