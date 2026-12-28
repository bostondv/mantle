import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { booted, useLayout } from '../layout.ts';
import { current } from '../router.ts';
import { installKeyboard } from './keyboard.ts';
import { AddMenu } from './AddMenu.tsx';
import { DemoBar } from './DemoBar.tsx';
import { OfflineBanner } from './OfflineBanner.tsx';
import { pageHeader } from './header.ts';
import { ProductBanner } from './ProductBanner.tsx';
import { Rail } from './Rail.tsx';
import { SheetHost } from './SheetHost.tsx';
import styles from './shell.module.css';
import { TabBar } from './TabBar.tsx';
import { TopBar } from './TopBar.tsx';

/** App chrome: rail (wide) or tab bar (phone), top bar, scrolling content, plus the Add menu and sheet host. */
export function Shell({ children }: { children: ComponentChildren }) {
  const layout = useLayout();
  const h = pageHeader.value;
  const path = current.value.path;
  // The screensaver is full screen with no chrome, whatever the screen asks for.
  const bare = h.bare || path === '/screensaver';
  useEffect(() => installKeyboard(), []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  return (
    <div class={`${styles.app}${bare ? ` ${styles.bare}` : ''}`} data-layout={layout} data-fill={h.fill && !bare ? '' : undefined}>
      {!bare && layout === 'wide' ? <Rail /> : null}
      <div class={styles.main}>
        <DemoBar />
        {!bare && !h.hidden ? <TopBar /> : null}
        {!bare ? <ProductBanner /> : null}
        <main class={styles.content} id="main">
          {children}
        </main>
        {!bare && layout === 'phone' ? <TabBar /> : null}
      </div>
      <OfflineBanner />
      {booted.value ? (
        <>
          <AddMenu />
          <SheetHost />
        </>
      ) : null}
    </div>
  );
}
