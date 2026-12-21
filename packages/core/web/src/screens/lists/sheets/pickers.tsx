// Small pickers shared by the Add task and Task sheets: the list chip (a radio menu of to-do lists) and the due date chip
// (the system date picker behind an invisible input laid over the chip, so one tap opens it everywhere).
import { useRef, useState } from 'preact/hooks';
import type { TaskListInfo } from '@fd/shared';
import { Icon, IconButton } from '@fd/ui';
import { MenuSheet } from '../../../shell/ControlRow.tsx';
import { today } from '../../../clock.ts';
import { dueView } from '../todo.ts';
import styles from './pickers.module.css';

export function ListPicker({ lists, value, onPick, title = 'Move to list' }: { lists: TaskListInfo[]; value: string; onPick: (id: string) => void; title?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const cur = lists.find((l) => l.id === value);
  return (
    <>
      <button ref={btn} type="button" class={`fd-chip fd-chip-md fd-chip-btn ${styles.listChip}`} aria-haspopup="menu" aria-label={`List: ${cur?.title ?? ''}`} onClick={() => setOpen(true)}>
        {cur?.emoji ? <span class={styles.emoji} aria-hidden="true">{cur.emoji}</span> : null}
        <span class={styles.listName}>{cur?.title ?? '…'}</span>
        <Icon name="chevron-down" />
      </button>
      {open ? (
        <MenuSheet
          label="List"
          title={title}
          value={value}
          options={lists.map((l) => ({ value: l.id, label: `${l.emoji ? `${l.emoji}  ` : ''}${l.title}` }))}
          onPick={onPick}
          onClose={() => setOpen(false)}
          anchor={btn.current}
        />
      ) : null}
    </>
  );
}

/** "Due date" chip, or the date with an × once set. `large` writes the long form ("Sat, Oct 10 · 2 days late") in a taller chip. */
export function DueChip({ value, onChange, large }: { value: string | null | undefined; onChange: (due: string | null) => void; large?: boolean }) {
  const view = value ? dueView(value, today()) : null;
  return (
    <span class={styles.dueGroup}>
      <label class={`fd-chip fd-chip-md fd-chip-btn ${styles.dueChip}${view?.tone ? ` ${styles[view.tone]}` : ''}${large ? ` ${styles.large}` : ''}`}>
        <Icon name="calendar" />
        {view ? (large ? view.detail : view.label) : 'Due date'}
        <input
          type="date"
          class={styles.dateInput}
          aria-label="Due date"
          value={value ?? ''}
          onClick={(e) => {
            try {
              e.currentTarget.showPicker?.();
            } catch {
              /* not allowed here: the invisible input is still what the tap lands on */
            }
          }}
          onChange={(e) => onChange(e.currentTarget.value || null)}
        />
      </label>
      {view ? <IconButton icon="x" size="sm" variant="ghost" aria-label="Clear due date" onClick={() => onChange(null)} /> : null}
    </span>
  );
}
