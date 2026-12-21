// Phone screen header pattern, the in-screen half: ONE control row under the top bar that never wraps and never scrolls
// sideways. Left a menu chip (current value + chevron), right compact icon controls, in between at most one dismissible
// summary chip for an active filter. Filters themselves live behind a top-bar icon (`PageHeader.phoneActions`) and open a
// `FilterSheet`. Phones only; wide screens keep their inline toolbars.
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { Button, Icon, Sheet } from '@fd/ui';
import styles from './ControlRow.module.css';

/** The row itself. Children, in order: `MenuChip`, optionally a `SummaryChip`, then a `ControlEnd` with the compact controls. */
export function ControlRow({ children }: { children: ComponentChildren }) {
  return <div class={styles.row}>{children}</div>;
}

/** Right-aligned group of compact controls (a Today chip, prev/next IconButtons). */
export function ControlEnd({ children }: { children: ComponentChildren }) {
  return <div class={styles.end}>{children}</div>;
}

/** A small text button for the row's end, e.g. "Today". */
export function TextChip({ children, onClick, 'aria-label': label }: { children: ComponentChildren; onClick: () => void; 'aria-label'?: string }) {
  return (
    <button type="button" class={styles.text} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

export interface MenuOption<T extends string> {
  value: T;
  label: string;
  /** Second line, e.g. a date range. */
  hint?: string;
}

/**
 * The radio menu sheet itself: a small bottom sheet holding a `role="menu"` of radio items (arrow keys, Home/End, Enter/Space,
 * Esc to close). Picking an item closes it and calls `onPick`. `MenuChip` opens one; a top-bar icon can render one directly.
 */
export function MenuSheet<T extends string>({
  label,
  value,
  options,
  onPick,
  onClose,
  title,
  anchor,
}: {
  label: string;
  value: T;
  options: MenuOption<T>[];
  onPick: (value: T) => void;
  onClose: () => void;
  title?: string;
  /** the control that opened it: wide screens drop the menu from it */
  anchor?: HTMLElement | null;
}) {
  const onKey = (e: KeyboardEvent) => {
    const items = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };
  return (
    <Sheet title={title ?? label} variant="popover" anchor={anchor} onClose={onClose}>
      <div role="menu" aria-label={label} class={styles.items} onKeyDown={onKey}>
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              autofocus={on}
              class={`${styles.item}${on ? ` ${styles.on}` : ''}`}
              onClick={() => {
                onClose();
                if (!on) onPick(o.value);
              }}
            >
              <span>
                {o.label}
                {o.hint ? <small>{o.hint}</small> : null}
              </span>
              {on ? <Icon name="check" /> : null}
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

/**
 * Menu chip: the current value with a chevron. A button with aria-haspopup="menu"; it opens a `MenuSheet`.
 */
export function MenuChip<T extends string>({
  label,
  value,
  valueLabel,
  options,
  onPick,
  title,
}: {
  /** Accessible name of the control and title of the menu, e.g. "Calendar view". */
  label: string;
  value: T;
  /** What the chip shows. Default: the label of the selected option. */
  valueLabel?: string;
  options: MenuOption<T>[];
  onPick: (value: T) => void;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const shown = valueLabel ?? options.find((o) => o.value === value)?.label ?? '';
  return (
    <>
      <button ref={btn} type="button" class={styles.menu} aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${shown}`} onClick={() => setOpen(true)}>
        <span>{shown}</span>
        <Icon name="chevron-down" />
      </button>
      {open ? <MenuSheet label={label} title={title} value={value} options={options} onPick={onPick} onClose={() => setOpen(false)} anchor={btn.current} /> : null}
    </>
  );
}

/** The single dismissible chip that says a filter is on, e.g. "Jamie ×" or "2 people ×". Tapping it clears the filter. */
export function SummaryChip({ children, color, onClear, label }: { children: ComponentChildren; color?: string; onClear: () => void; label: string }) {
  return (
    <button type="button" class={styles.summary} aria-label={`${label}. Clear filter`} onClick={onClear}>
      {color ? <i class={styles.dot} style={{ background: color }} aria-hidden="true" /> : null}
      <span>{children}</span>
      <Icon name="x" />
    </button>
  );
}

/**
 * Bottom sheet for a screen's filters (opened from the top-bar filter icon). Put the options in `children`; `Clear`
 * resets them (disabled when nothing is on), `Done` closes.
 */
export function FilterSheet({ title = 'Filter', onClose, onClear, canClear, children }: { title?: string; onClose: () => void; onClear: () => void; canClear: boolean; children: ComponentChildren }) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button size="lg" variant="ghost" disabled={!canClear} onClick={onClear}>
            Clear
          </Button>
          <Button size="lg" variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div class={styles.filters}>{children}</div>
    </Sheet>
  );
}

/** A labelled group inside a `FilterSheet`. */
export function FilterGroup({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div class={styles.group} role="group" aria-label={label}>
      <div class={styles.groupLabel} aria-hidden="true">
        {label}
      </div>
      <div class={styles.chips}>{children}</div>
    </div>
  );
}
