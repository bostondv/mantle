import { demo } from '../layout.ts';
import styles from './shell.module.css';

/** The bar of a demo household, above every screen. In the flow, so it covers nothing. */
export function DemoBar() {
  const info = demo.value;
  if (!info) return null;
  return (
    <aside class={styles.demo} aria-label="Demo">
      <span>This is a demo. It’s deleted after a day.</span>
      <a href={info.link.href}>{info.link.label}</a>
    </aside>
  );
}
