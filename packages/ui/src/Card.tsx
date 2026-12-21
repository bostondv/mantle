import type { ComponentChildren, HTMLAttributes } from 'preact';

/** White rounded surface (mock .card). `pad` adds the standard inner padding (20/22 px, 16 px on phones). */
export function Card({
  children,
  pad = true,
  as: Tag = 'div',
  class: cls,
  ...rest
}: {
  children?: ComponentChildren;
  pad?: boolean;
  as?: 'div' | 'section' | 'article' | 'li' | 'a';
  class?: string;
} & HTMLAttributes<HTMLElement>) {
  const T = Tag as 'div';
  return (
    <T class={`fd-card${pad ? ' fd-pad' : ''}${cls ? ` ${cls}` : ''}`} {...(rest as object)}>
      {children}
    </T>
  );
}

/** Small uppercase section label (mock .label). */
export function SectionLabel({ children, class: cls }: { children?: ComponentChildren; class?: string }) {
  return <div class={`fd-label${cls ? ` ${cls}` : ''}`}>{children}</div>;
}
