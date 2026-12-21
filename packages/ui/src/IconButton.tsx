import type { ButtonHTMLAttributes } from 'preact';
import { Icon } from './Icon.tsx';

type Props = {
  /** Lucide icon name. */
  icon: string;
  /** Required: icon-only controls need an accessible name. */
  'aria-label': string;
  size?: 'sm' | 'md' | 'lg';
  /** secondary = white circle with shadow, ghost = no background, dark = dark circle. */
  variant?: 'secondary' | 'ghost' | 'dark';
  /** Set for links. */
  href?: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'size'>;

/** Round icon-only button (40/48/56 px, hit area 48 px on phones and 64 px on wide screens). */
export function IconButton({ icon, size = 'md', variant = 'secondary', href, class: cls, ...rest }: Props) {
  const c = `fd-ibtn fd-ibtn-${variant} fd-ibtn-${size}${cls ? ` ${cls}` : ''}`;
  if (href !== undefined) {
    return (
      <a class={c} href={href} {...(rest as object)}>
        <Icon name={icon} />
      </a>
    );
  }
  return (
    <button type="button" class={c} {...rest}>
      <Icon name={icon} />
    </button>
  );
}
