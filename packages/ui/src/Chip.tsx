import type { ComponentChildren } from 'preact';
import type { Member } from '@fd/shared';
import { Icon } from './Icon.tsx';
import { personStyle } from './person.ts';

/**
 * Small rounded label. Static (a "pill" in the mocks) unless `onClick` is given, then a toggle button.
 * `member` tints it with that person's colour; `selected` shows the solid state.
 */
export function Chip({
  children,
  icon,
  member,
  selected,
  onClick,
  size,
  class: cls,
}: {
  children?: ComponentChildren;
  icon?: string;
  member?: Pick<Member, 'color'>;
  selected?: boolean;
  onClick?: () => void;
  /** Defaults to 'md' for a toggle button (a finger target) and 'sm' for a static label. */
  size?: 'sm' | 'md';
  class?: string;
}) {
  const c = `fd-chip fd-chip-${size ?? (onClick ? 'md' : 'sm')}${selected ? ' on' : ''}${onClick ? ' fd-chip-btn' : ''}${cls ? ` ${cls}` : ''}`;
  const style = member ? personStyle(member.color) : undefined;
  const body = (
    <>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </>
  );
  return onClick ? (
    <button type="button" class={c} style={style} aria-pressed={selected ?? false} onClick={onClick}>
      {body}
    </button>
  ) : (
    <span class={c} style={style}>
      {body}
    </span>
  );
}
