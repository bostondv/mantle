import type { Member } from '@fd/shared';
import { personStyle } from './person.ts';

/**
 * "Who's adding?" avatar row for Add sheets. Frame only (a phone already knows who is signed in): render it only
 * when the session is a frame, or use `<WhoIsAddingRow/>` from packages/core/web/src/shell, which checks for you.
 * `value` is the selected member id (null = nobody, i.e. "the frame").
 */
export function WhoIsAdding({
  members,
  value,
  onChange,
  deviceName,
}: {
  members: Pick<Member, 'id' | 'name' | 'color'>[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** Name of this device, shown as the skip option ("or just Kitchen frame"). */
  deviceName?: string;
}) {
  return (
    <div class="fd-who" role="radiogroup" aria-label="Who's adding?">
      <span class="fd-who-q">Who’s adding?</span>
      {members.map((m) => (
        <button
          key={m.id}
          type="button"
          role="radio"
          aria-checked={value === m.id}
          aria-label={m.name}
          class={`fd-av fd-av-md${value === m.id ? ' pick' : ''}`}
          style={personStyle(m.color)}
          onClick={() => onChange(value === m.id ? null : m.id)}
        >
          {m.name.slice(0, 1).toUpperCase()}
        </button>
      ))}
      <button type="button" class="fd-who-skip" onClick={() => onChange(null)} aria-pressed={value === null}>
        or just “{deviceName ?? 'this device'}”
      </button>
    </div>
  );
}
