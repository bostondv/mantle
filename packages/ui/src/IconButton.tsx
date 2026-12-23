import type { ButtonHTMLAttributes } from 'preact';
import { busyLink, ButtonSpinner } from './Button.tsx';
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
  /** Waiting on the server: a spinner covers the icon, the size stays, clicks are ignored. */
  loading?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'size'>;

/** Round icon-only button (40/48/56 px, hit area 48 px on phones and 64 px on wide screens). */
export function IconButton({ icon, size = 'md', variant = 'secondary', href, class: cls, loading, disabled, ...rest }: Props) {
  const c = `fd-ibtn fd-ibtn-${variant} fd-ibtn-${size}${loading ? ' fd-loading' : ''}${cls ? ` ${cls}` : ''}`;
  if (href !== undefined) {
    return (
      <a class={c} href={href} {...(rest as object)} {...(loading ? busyLink : {})}>
        <Icon name={icon} />
        {loading ? <ButtonSpinner /> : null}
      </a>
    );
  }
  return (
    <button type="button" class={c} {...rest} disabled={loading || disabled} aria-busy={loading ? 'true' : undefined}>
      <Icon name={icon} />
      {loading ? <ButtonSpinner /> : null}
    </button>
  );
}
