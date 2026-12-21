import type { Member } from '@fd/shared';
import { personStyle } from './person.ts';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg';
type Who = Pick<Member, 'name' | 'color'>;

/** Round initial in the member's colour. xs 22 | sm 30 | md 44 | lg 64 px. `off` greys it out (e.g. a filtered-out person). */
export function Avatar({ member, size = 'md', off, class: cls }: { member: Who; size?: AvatarSize; off?: boolean; class?: string }) {
  return (
    <span class={`fd-av fd-av-${size}${off ? ' off' : ''}${cls ? ` ${cls}` : ''}`} style={personStyle(member.color)} title={member.name}>
      {member.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * A row of avatars. Default overlaps them like a stack (mock .stack); `spread` separates them (the top bar).
 * `max` collapses extras into a "+N" bubble.
 */
export function AvatarStack({
  members,
  size = 'sm',
  spread,
  max,
  off,
}: {
  members: Who[];
  size?: AvatarSize;
  spread?: boolean;
  max?: number;
  /** Names to grey out. */
  off?: string[];
}) {
  const shown = max !== undefined ? members.slice(0, max) : members;
  const extra = members.length - shown.length;
  return (
    <span class={`fd-stack${spread ? ' fd-stack-spread' : ''}`}>
      {shown.map((m) => (
        <Avatar key={m.name} member={m} size={size} off={off?.includes(m.name)} />
      ))}
      {extra > 0 ? <span class={`fd-av fd-av-${size} fd-av-more`}>+{extra}</span> : null}
    </span>
  );
}
