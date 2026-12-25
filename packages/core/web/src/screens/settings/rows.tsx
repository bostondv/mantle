// The building blocks of a Settings page: groups of rows (a link, an action, a select, a text field, a switch, colours). Every control
// saves as it is changed: a select, a switch and a colour at once, a text field when it is left or Enter is pressed.
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { Button, Icon, Skeleton, Toggle } from '@fd/ui';
import { useLayout } from '../../layout.ts';
import styles from './rows.module.css';

/** A titled card of rows, with an optional note under it. */
export function Group({ title, note, level, children }: { title?: string; note?: ComponentChildren; level?: 2 | 3; children: ComponentChildren }) {
  const id = useId();
  // a phone's page title is the top bar's h1; on wide screens the page has its own h2
  const phone = useLayout() === 'phone';
  const H = (level ?? (phone ? 2 : 3)) === 2 ? 'h2' : 'h3';
  return (
    <section class={styles.group} aria-labelledby={title ? id : undefined}>
      {title ? (
        <H class={styles.groupTitle} id={id}>
          {title}
        </H>
      ) : null}
      <div class={styles.rows}>{children}</div>
      {note ? <p class={styles.note}>{note}</p> : null}
    </section>
  );
}

const Lead = ({ children }: { children?: ComponentChildren }) => (children ? <span class={styles.lead}>{children}</span> : null);

/** A row's words: the title and a smaller second line. */
const Words = ({ title, sub, id }: { title: ComponentChildren; sub?: ComponentChildren; id?: string }) => (
  <span class={styles.words}>
    <b id={id}>{title}</b>
    {sub ? <small>{sub}</small> : null}
  </span>
);

interface Common {
  title: ComponentChildren;
  sub?: ComponentChildren;
  /** an icon name, or an avatar */
  lead?: ComponentChildren;
}

const leadOf = (lead: ComponentChildren) => (typeof lead === 'string' ? <Icon name={lead} /> : lead);

/** A row that only shows something, with whatever sits at its end (a value, a button). */
export function Row({ title, sub, lead, children }: Common & { children?: ComponentChildren }) {
  return (
    <div class={styles.row}>
      <Lead>{leadOf(lead)}</Lead>
      <Words title={title} sub={sub} />
      {children}
    </div>
  );
}

/** The words at the end of a row. */
export const Value = ({ children }: { children: ComponentChildren }) => <span class={styles.value}>{children}</span>;

/** A small pill at the end of a row. `good` is the green one. */
export const Tag = ({ children, good }: { children: ComponentChildren; good?: boolean }) => <span class={`${styles.tag}${good ? ` ${styles.good}` : ''}`}>{children}</span>;

/** A row that opens another page. */
export function LinkRow({ title, sub, lead, value, href, current, onPointerDown }: Common & { value?: ComponentChildren; href: string; current?: boolean; onPointerDown?: () => void }) {
  return (
    <a class={`${styles.row} ${styles.tap}${current ? ` ${styles.on}` : ''}`} href={href} aria-current={current ? 'page' : undefined} onPointerDown={onPointerDown}>
      <Lead>{leadOf(lead)}</Lead>
      <Words title={title} sub={sub} />
      {value ? <Value>{value}</Value> : null}
      <Icon name="chevron-right" class={styles.chevron} />
    </a>
  );
}

/** A row that opens a sheet for what it shows (a person, a place). */
export function OpenRow({ title, sub, lead, children, disabled, onClick }: Common & { children?: ComponentChildren; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" class={`${styles.row} ${styles.tap}`} disabled={disabled} onClick={onClick}>
      <Lead>{leadOf(lead)}</Lead>
      <Words title={title} sub={sub} />
      {children}
      <Icon name="chevron-right" class={styles.chevron} />
    </button>
  );
}

/** A row that does something: add, invite, export, leave. */
export function ActionRow({ icon, label, danger, disabled, loading, href, onClick }: { icon: string; label: string; danger?: boolean; disabled?: boolean; loading?: boolean; href?: string; onClick?: () => void }) {
  const cls = `${styles.row} ${styles.tap} ${styles.action}${danger ? ` ${styles.danger}` : ''}`;
  const body = (
    <>
      <Lead>
        <Icon name={icon} />
      </Lead>
      <b>{label}</b>
    </>
  );
  if (href !== undefined) {
    return (
      <a class={cls} href={href}>
        {body}
      </a>
    );
  }
  return (
    <button type="button" class={cls} disabled={disabled || loading} aria-busy={loading ? 'true' : undefined} onClick={onClick}>
      {body}
      {loading ? <span class={styles.spin} aria-hidden="true" /> : null}
    </button>
  );
}

export interface Option {
  value: string;
  label: string;
}

/** A choice from a list. */
export function SelectRow({
  title,
  sub,
  lead,
  label,
  value,
  options,
  disabled,
  onValue,
}: Common & {
  /** the control's name, when the title alone does not say it */
  label?: string;
  value: string;
  options: Option[];
  disabled?: boolean;
  onValue: (value: string) => void;
}) {
  const id = useId();
  return (
    <div class={styles.row}>
      <Lead>{leadOf(lead)}</Lead>
      <Words title={title} sub={sub} id={id} />
      <span class={`${styles.select}${disabled ? ` ${styles.off}` : ''}`}>
        {/* invisible over the whole row, so the row is as wide as what is chosen and not as the longest choice */}
        <select aria-label={label} aria-labelledby={label ? undefined : id} value={value} disabled={disabled} onChange={(e) => onValue(e.currentTarget.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span class={styles.chosen} aria-hidden="true">
          {options.find((o) => o.value === value)?.label}
          <Icon name="chevron-down" />
        </span>
      </span>
    </div>
  );
}

/** An on or off choice. */
export function ToggleRow({ title, sub, label, checked, disabled, onChange }: { title: string; sub?: ComponentChildren; label?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <Row title={title} sub={sub}>
      <Toggle label={label ?? title} checked={checked} disabled={disabled} onChange={onChange} />
    </Row>
  );
}

/**
 * A text or time field that saves itself: when it is left, on Enter, when its page closes, and for a time also once it has been still for
 * a moment (a time picker keeps the focus). `onSave` answers whether it was saved. What was typed stays when it was not, with Try again.
 */
export function FieldRow({ title, value, type = 'text', maxLength, onSave }: { title: string; value: string; type?: 'text' | 'time'; maxLength?: number; onSave: (value: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const sending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = useId();

  async function commit(typed: string | null) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (typed === null) return;
    const next = typed.trim();
    if (!next || next === value) {
      // emptied, or back to what is saved: show what is saved
      setDraft(null);
      setFailed(false);
      return;
    }
    if (sending.current === next) return;
    sending.current = next;
    setFailed(false);
    const ok = await onSave(next);
    if (sending.current === next) sending.current = null;
    if (ok) setDraft((d) => (d === typed ? null : d));
    else setFailed(true);
  }

  // leaving the page with something typed (a swipe back never blurs the field) saves it too
  const leave = useRef<() => void>(() => {});
  leave.current = () => {
    if (draft !== null && !failed) void commit(draft);
  };
  useEffect(() => () => leave.current(), []);

  return (
    <div class={styles.row}>
      <Words title={title} sub={failed ? <span class={styles.bad}>Not saved</span> : undefined} id={id} />
      <input
        class={styles.input}
        type={type as 'time'}
        aria-labelledby={id}
        aria-invalid={failed || undefined}
        autoComplete="off"
        enterKeyHint="done"
        maxLength={maxLength}
        value={draft ?? value}
        onInput={(e) => {
          const typed = e.currentTarget.value;
          setDraft(typed);
          if (type === 'time' && typed) {
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => void commit(typed), 800);
          }
        }}
        onBlur={() => void commit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {failed ? (
        <Button size="sm" onClick={() => void commit(draft)}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

/** A plain field of a small form (nothing is saved until the form's own button). */
export function InputRow({ title, value, placeholder, maxLength, onValue }: { title: string; value: string; placeholder?: string; maxLength?: number; onValue: (value: string) => void }) {
  const id = useId();
  return (
    <div class={styles.row}>
      <Words title={title} id={id} />
      <input class={styles.input} type="text" aria-labelledby={id} autoComplete="off" placeholder={placeholder} maxLength={maxLength} value={value} onInput={(e) => onValue(e.currentTarget.value)} />
    </div>
  );
}

export interface Swatch {
  value: string;
  name: string;
  hex: string;
}

/** A colour from a small palette. */
export function ColourRow({ title, sub, value, colours, disabled, onValue }: { title: string; sub?: string; value: string; colours: Swatch[]; disabled?: boolean; onValue: (value: string) => void }) {
  return (
    <div class={`${styles.row} ${styles.stack}`}>
      <Words title={title} sub={sub} />
      <div class={styles.swatches} role="group" aria-label={title}>
        {colours.map((c) => (
          <button
            key={c.value}
            type="button"
            class={`${styles.swatch}${c.value === value ? ` ${styles.picked}` : ''}`}
            style={{ background: c.hex }}
            title={c.name}
            aria-label={c.name}
            aria-pressed={c.value === value}
            disabled={disabled}
            onClick={() => onValue(c.value)}
          />
        ))}
      </div>
    </div>
  );
}

/** Rows still loading: the height of the rows that replace them. */
export const LoadingRows = ({ n }: { n: number }) => (
  <>
    {Array.from({ length: n }, (_, i) => (
      <div class={styles.row} key={i}>
        <Skeleton height={16} width="45%" />
      </div>
    ))}
  </>
);

/** Rows that did not load, with another try. */
export function FailedRow({ what, retry }: { what: string; retry: () => void }) {
  return (
    <Row title={`Couldn’t load ${what}`} sub="Check your connection and try again.">
      <Button size="sm" onClick={retry}>
        Try again
      </Button>
    </Row>
  );
}

/** Something that needs attention, above the groups. */
export const Warning = ({ children }: { children: ComponentChildren }) => (
  <div class={styles.warning} role="alert">
    {children}
  </div>
);

/** A line inside a group of rows that has nothing to show. */
export const Nothing = ({ children }: { children: ComponentChildren }) => <p class={styles.nothing}>{children}</p>;
