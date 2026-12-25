import { Icon } from '@fd/ui';
import { current } from '../router.ts';
import { preloadSheetsSoon } from '../sheets.ts';
import { openAddMenu } from './addMenuState.ts';
import { TAB_FOR } from './nav.ts';
import styles from './shell.module.css';

const tab = (id: string, icon: string, label: string, href: string, on: string | undefined) => (
  <a href={href} class={on === id ? styles.on : ''} aria-current={on === id ? 'page' : undefined}>
    <Icon name={icon} />
    {label}
  </a>
);

/** Phone tab bar: Today, Calendar, Add (raised, centre), Meals, Lists. Meals stays lit on Recipes. */
export function TabBar() {
  const nav = current.value.route?.nav;
  const on = nav ? TAB_FOR[nav] : undefined;
  return (
    <nav class={styles.tabbar} aria-label="Main" data-tabbar>
      {tab('today', 'house', 'Today', '/', on)}
      {tab('calendar', 'calendar', 'Calendar', '/calendar', on)}
      <button type="button" class={styles.tabAdd} aria-label="Add" aria-haspopup="dialog" onPointerDown={preloadSheetsSoon} onClick={openAddMenu}>
        <Icon name="plus" />
      </button>
      {tab('meals', 'utensils', 'Meals', '/meals', on)}
      {tab('lists', 'list', 'Lists', '/lists', on)}
    </nav>
  );
}
