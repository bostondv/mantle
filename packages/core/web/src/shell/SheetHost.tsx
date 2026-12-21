import { activeSheet, closeSheet } from '../sheets.ts';
import styles from './shell.module.css';

/**
 * Renders the sheet opened with openSheet(name, props) from sheets.ts. The registered component receives its props
 * plus `close`, and renders its own <Sheet title onClose={close}>...</Sheet> from @fd/ui. While the sheet's chunk
 * loads, a thin progress bar shows at the top.
 */
export function SheetHost() {
  const s = activeSheet.value;
  if (!s) return null;
  const Component = s.Component;
  if (!Component) return <div class={styles.busy} role="progressbar" aria-label="Loading" />;
  return <Component {...s.props} close={closeSheet} />;
}
