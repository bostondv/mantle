import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { extraBanner } from '../extensions.ts';

/**
 * The product's banner (startApp's `banner`), drawn above every screen. Its code loads when the shell first shows it; a product
 * that adds none draws nothing.
 */
export function ProductBanner() {
  const load = extraBanner();
  const [Banner, setBanner] = useState<ComponentType | null>(null);
  useEffect(() => {
    if (!load) return;
    let live = true;
    load().then(
      (m) => {
        if (live) setBanner(() => m.default);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [load]);
  return Banner ? <Banner /> : null;
}
