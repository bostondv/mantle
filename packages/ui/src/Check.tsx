import { Icon } from './Icon.tsx';

/**
 * Round tick (mock .check). Fills with the surrounding person colour (`--c`) when checked; the tick scales
 * in with transform/opacity only. Put it inside an element with `personStyle(color)` or a `.p-x` class.
 */
export function Check({
  checked,
  onChange,
  label,
  size = 'md',
  disabled,
}: {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  /** Accessible name, e.g. the task title. */
  label: string;
  size?: 'md' | 'lg';
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      class={`fd-check fd-check-${size}${checked ? ' on' : ''}`}
      onClick={() => onChange?.(!checked)}
    >
      <Icon name="check" stroke-width="3" />
    </button>
  );
}
