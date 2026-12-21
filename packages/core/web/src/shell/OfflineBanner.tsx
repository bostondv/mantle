import { Icon } from '@fd/ui';
import { online } from '../net.ts';
import styles from './shell.module.css';

/** A small pill at the top while the server can't be reached. It never takes taps (the app underneath stays usable). */
export function OfflineBanner() {
  if (online.value) return null;
  return (
    <div class={styles.offline} role="status">
      <Icon name="wifi-off" />
      You’re offline. Changes can’t be saved.
    </div>
  );
}
