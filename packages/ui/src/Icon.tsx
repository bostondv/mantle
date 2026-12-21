import type { SVGAttributes } from 'preact';

declare const __ICON_SPRITE__: string | undefined;
/** The sprite URL, versioned by its content hash at build time (vite define); plain in Ladle and tests. */
const SPRITE = typeof __ICON_SPRITE__ === 'string' ? __ICON_SPRITE__ : '/icons.svg';

/**
 * Icon from the Lucide sprite (public/icons.svg, built from packages/core/web/src/icons.ts).
 * `name` is the Lucide icon name, e.g. "house". Add new names to packages/core/web/src/icons.ts.
 */
export function Icon({ name, class: cls = 'i', ...rest }: { name: string; class?: string } & SVGAttributes<SVGSVGElement>) {
  return (
    <svg
      class={cls}
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <use href={`${SPRITE}#i-${name}`} />
    </svg>
  );
}
