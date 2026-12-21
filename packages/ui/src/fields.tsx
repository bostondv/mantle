import type { ComponentChildren, InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from 'preact';
import { useId, useRef } from 'preact/hooks';
import { Icon } from './Icon.tsx';

interface FieldProps {
  label?: string;
  hint?: string;
  /** Error text; also sets aria-invalid. */
  error?: string;
}

/** Label + control + hint/error wrapper. Used by TextField, TextArea and Select; use it directly for custom controls. */
export function Field({ label, hint, error, id, children }: FieldProps & { id: string; children: ComponentChildren }) {
  return (
    <div class={`fd-field${error ? ' invalid' : ''}`}>
      {label ? (
        <label class="fd-field-label" for={id}>
          {label}
        </label>
      ) : null}
      {children}
      {error ? (
        <div class="fd-field-msg err" id={`${id}-msg`} role="alert">
          {error}
        </div>
      ) : hint ? (
        <div class="fd-field-msg" id={`${id}-msg`}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

type InputProps = FieldProps & { onValue?: (value: string) => void } & InputHTMLAttributes<HTMLInputElement>;

/** Single-line input. `onValue(string)` is a shortcut for onInput. */
export function TextField({ label, hint, error, onValue, onInput, id, class: cls, ...rest }: InputProps) {
  const auto = useId();
  const fid = (id as string | undefined) ?? auto;
  return (
    <Field label={label} hint={hint} error={error} id={fid}>
      <input
        id={fid}
        class={`fd-input${cls ? ` ${cls as string}` : ''}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${fid}-msg` : undefined}
        onInput={(e) => {
          onInput?.(e);
          onValue?.((e.currentTarget as HTMLInputElement).value);
        }}
        {...(rest as object)}
      />
    </Field>
  );
}

type AreaProps = FieldProps & { onValue?: (value: string) => void } & TextareaHTMLAttributes<HTMLTextAreaElement>;

/** Multi-line input. */
export function TextArea({ label, hint, error, onValue, onInput, id, class: cls, rows = 4, ...rest }: AreaProps) {
  const auto = useId();
  const fid = (id as string | undefined) ?? auto;
  return (
    <Field label={label} hint={hint} error={error} id={fid}>
      <textarea
        id={fid}
        rows={rows}
        class={`fd-input fd-textarea${cls ? ` ${cls as string}` : ''}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${fid}-msg` : undefined}
        onInput={(e) => {
          onInput?.(e);
          onValue?.((e.currentTarget as HTMLTextAreaElement).value);
        }}
        {...(rest as object)}
      />
    </Field>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

/** Native select with the app's styling. `options` or children `<option>`s; `onValue(string)` on change. */
export function Select({
  label,
  hint,
  error,
  options,
  value,
  onValue,
  id,
  children,
  ...rest
}: FieldProps & {
  options?: SelectOption[];
  value?: string;
  onValue?: (value: string) => void;
  id?: string;
  children?: ComponentChildren;
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  const auto = useId();
  const fid = (id as string | undefined) ?? auto;
  return (
    <Field label={label} hint={hint} error={error} id={fid}>
      <div class="fd-select">
        <select
          id={fid}
          class="fd-input"
          value={value}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onValue?.(e.currentTarget.value)}
          {...(rest as object)}
        >
          {options ? options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>) : children}
        </select>
        <Icon name="chevron-down" />
      </div>
    </Field>
  );
}

type SearchProps = { onValue?: (value: string) => void; clearLabel?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

/** Search box with a magnifier and a clear (x) button that shows only while there is text. Clearing sends the same input
 *  event a keystroke would (so `onInput` and `onValue` both fire) and keeps focus in the box. */
export function SearchField({ onValue, onInput, class: cls, value, clearLabel = 'Clear search', ...rest }: SearchProps) {
  const ref = useRef<HTMLInputElement>(null);
  const clear = () => {
    const el = ref.current;
    if (!el) return;
    el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
  };
  return (
    <label class={`fd-search${cls ? ` ${cls as string}` : ''}`}>
      <Icon name="search" />
      <input
        ref={ref}
        type="search"
        value={value}
        onInput={(e) => {
          onInput?.(e);
          onValue?.((e.currentTarget as HTMLInputElement).value);
        }}
        {...(rest as object)}
      />
      {value ? (
        <button type="button" class="fd-search-x" aria-label={clearLabel} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} onClick={clear}>
          <Icon name="x" />
        </button>
      ) : null}
    </label>
  );
}
