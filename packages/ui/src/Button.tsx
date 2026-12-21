import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { Icon } from './Icon.tsx';

export type ButtonVariant = 'primary' | 'secondary' | 'dark' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

type Props = {
  /** primary = Kiln Terracotta, secondary = vellum pill with a carved-stone outline (the default), dark = soot, ghost = text only, danger = brick red. */
  variant?: ButtonVariant | 'default';
  /** sm 38px (inline/list rows), md 48px, lg 56px (sheet actions). Hit area is extended to 48/64 px. */
  size?: ButtonSize;
  /** Lucide icon name shown before the label. */
  icon?: string;
  /** Stretch to the full width of the container. */
  block?: boolean;
  /** Renders an <a> instead of a <button> (router intercepts same-origin links). */
  href?: string;
  children?: ComponentChildren;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'size'>;

/** Pill button. `<Button variant="primary" icon="plus" onClick={...}>Add</Button>` */
export function Button({ variant = 'secondary', size = 'md', icon, block, href, children, class: cls, ...rest }: Props) {
  const v = variant === 'default' ? 'secondary' : variant;
  const c = `fd-btn fd-btn-${v} fd-btn-${size}${block ? ' fd-btn-block' : ''}${cls ? ` ${cls}` : ''}`;
  const body = (
    <>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </>
  );
  if (href !== undefined) {
    return (
      <a class={c} href={href} {...(rest as object)}>
        {body}
      </a>
    );
  }
  return (
    <button type="button" class={c} {...rest}>
      {body}
    </button>
  );
}
