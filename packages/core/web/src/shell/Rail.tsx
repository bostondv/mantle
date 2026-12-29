import { Icon, Monogram } from '@fd/ui';
import { current } from '../router.ts';
import { preloadSheetsSoon } from '../sheets.ts';
import { openAddMenu } from './addMenuState.ts';
import { useNav } from './nav.ts';
import styles from './shell.module.css';

/** Wide-layout nav rail: the Mantle monogram, the sections the family shows (in its order), then Add, Settings and Sleep at the bottom. */
export function Rail() {
  const nav = current.value.route?.nav;
  const sections = useNav();
  return (
    <nav class={styles.rail} aria-label="Main">
      <a href="/" class={styles.brand} aria-label="Mantle home" aria-current={nav === 'today' ? 'page' : undefined}>
        <Monogram size={32} />
      </a>
      {sections.map((n) => (
        <a key={n.id} href={n.href} class={`${styles.nav}${nav === n.id ? ` ${styles.on}` : ''}`} aria-current={nav === n.id ? 'page' : undefined}>
          <Icon name={n.icon} />
          {n.label}
        </a>
      ))}
      <div class={styles.spacer} />
      <button type="button" class={styles.addBtn} aria-label="Add" aria-haspopup="dialog" onPointerDown={preloadSheetsSoon} onClick={openAddMenu}>
        <Icon name="plus" />
        <span>Add</span>
      </button>
      <a href="/settings" class={`${styles.nav}${nav === 'settings' ? ` ${styles.on}` : ''}`} aria-current={nav === 'settings' ? 'page' : undefined}>
        <Icon name="settings" />
        Settings
      </a>
      <a href="/screensaver" class={styles.nav}>
        <Icon name="moon" />
        Sleep
      </a>
    </nav>
  );
}
