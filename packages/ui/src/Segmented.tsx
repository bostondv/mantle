import { Icon } from './Icon.tsx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: string;
  /** Renders a link (navigation) instead of a button. */
  href?: string;
}

/** Pill switcher (mock .seg), e.g. Day / Week / Month. `onChange` is not called for link options. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  class: cls,
}: {
  options: SegmentedOption<T>[];
  value: T;
  onChange?: (value: T) => void;
  /** Accessible name of the group. */
  label?: string;
  class?: string;
}) {
  return (
    <div class={`fd-seg${cls ? ` ${cls}` : ''}`} role="group" aria-label={label}>
      {options.map((o) => {
        const on = o.value === value;
        const body = (
          <>
            {o.icon ? <Icon name={o.icon} /> : null}
            {o.label}
          </>
        );
        return o.href !== undefined ? (
          <a key={o.value} href={o.href} class={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
            {body}
          </a>
        ) : (
          <button key={o.value} type="button" class={on ? 'on' : ''} aria-pressed={on} onClick={() => onChange?.(o.value)}>
            {body}
          </button>
        );
      })}
    </div>
  );
}
