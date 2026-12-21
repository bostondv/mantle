// The Subtasks block and the "Subtask of" picker of the task sheet and the docked pane (docs/design/subtasks.md). The block is
// for a top-level task: a checklist of its subtasks (tick, remove, drag to reorder among them) and an add field that keeps focus
// after Return, so several can be typed in a row. The picker turns the task into a subtask of another top-level task of the
// same list, or back into a top-level task. Every write is optimistic (itemOps.ts, addItem.ts); a failed add stays as a
// "Not saved" row here.
import { useRef, useState } from 'preact/hooks';
import type { TaskItem } from '@fd/shared';
import { Check, Icon, IconButton } from '@fd/ui';
import { MenuSheet } from '../../../shell/ControlRow.tsx';
import { drag, gapAt, gapKey, gapTarget, pillGhost, startPress } from '../../../lib/press-drag.ts';
import { addMany } from '../addAfter.ts';
import { addItem } from '../addItem.ts';
import { pastedLines } from '../lines.ts';
import { reorderSubtask, reparent, removeItem, tickItem } from '../itemOps.ts';
import { dropUnsaved, unsaved, type Unsaved } from '../unsaved.ts';
import { lineClass } from '../Picker.tsx';
import styles from './Subtasks.module.css';

const isTmp = (i: TaskItem) => i.id.startsWith('tmp-');

export function SubtasksBlock({ parent, subs }: { parent: TaskItem; subs: TaskItem[] }) {
  // open ones first, ticked ones after, like the list itself
  const shown = [...subs.filter((s) => !s.completed), ...subs.filter((s) => s.completed)];
  const open = shown.filter((s) => !s.completed);
  const done = shown.length - open.length;
  const [draft, setDraft] = useState('');
  const ul = useRef<HTMLUListElement>(null);
  const d = drag.value;
  const dragged = d ? shown.find((s) => s.id === d.id) : undefined;
  const pending = unsaved.value.filter((u) => u.list === parent.list_id && u.parent === parent.id);

  /** the section a subtask sits in (open or ticked) and its place there */
  const sectionOf = (s: TaskItem) => (s.completed ? shown.slice(open.length) : open);
  const afterFor = (s: TaskItem, to: number) => {
    const without = sectionOf(s).filter((x) => x.id !== s.id);
    return to === 0 ? null : without[to - 1]!.id;
  };

  const press = (e: PointerEvent, s: TaskItem) => {
    if (isTmp(s) || sectionOf(s).length < 2) return;
    const sec = sectionOf(s);
    const from = sec.findIndex((x) => x.id === s.id);
    const offset = s.completed ? open.length : 0;
    startPress(e, s.id, {
      resolve: (x, y) => {
        const els = [...(ul.current?.querySelectorAll<HTMLElement>('li[data-sub]') ?? [])];
        const gap = gapAt(els, x, y);
        if (gap === null) return null;
        const local = gap - offset;
        return local < 0 || local > sec.length ? null : gapKey(local, from);
      },
      ghost: () => pillGhost(s.title),
      onDrop: (key) => void reorderSubtask(s, afterFor(s, gapTarget(Number(key), from))),
    });
  };

  const keyRow = (e: KeyboardEvent, s: TaskItem) => {
    const step = e.altKey && e.key === 'ArrowUp' ? -1 : e.altKey && e.key === 'ArrowDown' ? 1 : 0;
    if (!step || isTmp(s)) return;
    e.preventDefault();
    const sec = sectionOf(s);
    const to = sec.findIndex((x) => x.id === s.id) + step;
    if (to < 0 || to >= sec.length) return;
    void reorderSubtask(s, afterFor(s, to));
    // the move re-renders more than once: put focus back on the handle if it fell to the page
    const sel = `li[data-sub="${CSS.escape(s.id)}"] [data-handle]`;
    for (const wait of [0, 60, 300, 800]) {
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        ul.current?.querySelector<HTMLElement>(sel)?.focus();
      }, wait);
    }
  };

  const retry = (u: Unsaved) => {
    dropUnsaved(u.id);
    void addItem(u.list, u.title, { parent_id: parent.id });
  };

  return (
    <section class={styles.block} aria-label="Subtasks">
      <div class={styles.lbl}>
        <span class="fd-field-label">Subtasks</span>
        {shown.length ? <span class={styles.count}>{done} of {shown.length}</span> : null}
      </div>
      {shown.length || pending.length ? (
        <ul class={styles.box} ref={ul}>
          {shown.map((s) => {
            const own = !isTmp(s);
            const section = sectionOf(s);
            const i = section.findIndex((x) => x.id === s.id);
            const line = d && dragged && dragged.completed === s.completed ? lineClass(d.over, i, section.length, styles.lineBefore!, styles.lineAfter!) : '';
            return (
              <li
                key={s.id}
                data-sub={s.id}
                class={`${styles.row}${s.completed ? ` ${styles.done}` : ''}${d?.id === s.id ? ` ${styles.lifted}` : ''}${line}`}
                onPointerDown={(e) => press(e, s)}
              >
                <Check checked={s.completed} label={s.title} disabled={!own} onChange={(completed) => void tickItem(s, completed)} />
                <span class={styles.title}>{s.title}</span>
                {own && section.length > 1 ? (
                  <button
                    type="button"
                    class={styles.handle}
                    data-handle=""
                    aria-label={`Move ${s.title}`}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    onKeyDown={(e) => keyRow(e, s)}
                  >
                    <Icon name="grip-vertical" />
                  </button>
                ) : null}
                {own ? <IconButton icon="x" size="sm" variant="ghost" class={styles.rm} aria-label={`Remove ${s.title}`} data-nodrag="" onClick={() => void removeItem(s)} /> : null}
              </li>
            );
          })}
          {pending.map((u) => (
            <li key={u.id} class={`${styles.row} ${styles.unsaved}`}>
              <Icon name="wifi-off" />
              <button type="button" class={styles.unsavedTitle} disabled={u.saving} onClick={() => retry(u)}>
                {u.title}
                <small>{u.saving ? 'Saving…' : 'Not saved — tap to retry'}</small>
              </button>
              <IconButton icon="x" size="sm" variant="ghost" aria-label={`Discard ${u.title}`} onClick={() => dropUnsaved(u.id)} />
            </li>
          ))}
        </ul>
      ) : null}
      <form
        class={styles.add}
        onSubmit={(e) => {
          e.preventDefault();
          const title = draft.trim();
          if (!title) return;
          setDraft(''); // the field stays focused: the next one can be typed straight away
          void addItem(parent.list_id, title, { parent_id: parent.id });
        }}
      >
        <Icon name="plus" />
        <input
          class={styles.addInput}
          value={draft}
          placeholder="Add a subtask"
          aria-label={`Add a subtask to ${parent.title}`}
          autoComplete="off"
          enterKeyHint="done"
          onInput={(e) => setDraft(e.currentTarget.value)}
          onPaste={(e) => {
            // several lines: one subtask each, in order, at the end of this task's subtasks
            const lines = pastedLines(e);
            if (!lines) return;
            e.preventDefault();
            setDraft('');
            addMany(parent.list_id, lines, { parent_id: parent.id });
          }}
        />
        {draft.trim() ? (
          // keeps the focus (and the keyboard) in the field
          <IconButton type="submit" icon="arrow-up" size="sm" variant="dark" aria-label="Add subtask" onMouseDown={(e) => e.preventDefault()} />
        ) : null}
      </form>
      <p class={styles.hint}>Return adds another{shown.length > 1 ? '. Drag a row to reorder.' : '.'}</p>
    </section>
  );
}

/**
 * "Subtask of": the parent (or None), the same menu behind both the field and "Move under…", and "Make top level" for a
 * subtask. `tops` are the list's top-level tasks. Not shown for a task that has subtasks of its own.
 */
export function SubtaskOf({ item, tops }: { item: TaskItem; tops: TaskItem[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null | false>(false);
  const field = useRef<HTMLButtonElement>(null);
  const parent = item.parent_id ? tops.find((t) => t.id === item.parent_id) : undefined;
  const options = tops.filter((t) => t.id !== item.id && !isTmp(t) && (!t.completed || t.id === item.parent_id));
  const value = item.parent_id ?? '';
  const pick = (id: string) => {
    if (id === value) return;
    void reparent(item, id || null);
  };
  if (!options.length && !item.parent_id) return null; // nothing to nest under
  return (
    <>
      <div class={styles.group}>
        <span class="fd-field-label">Subtask of</span>
        <button ref={field} type="button" class={styles.pick} aria-haspopup="menu" aria-label={`Subtask of: ${parent?.title ?? 'None'}`} onClick={() => setAnchor(field.current)}>
          <span class={parent ? undefined : styles.none}>{parent?.title ?? 'None'}</span>
          <Icon name="chevron-down" />
        </button>
        <div class={styles.chips}>
          {item.parent_id ? (
            <button type="button" class="fd-chip fd-chip-md fd-chip-btn" onClick={() => pick('')}>
              <Icon name="indent-decrease" />
              Make top level
            </button>
          ) : null}
          {options.length ? (
            <button type="button" class="fd-chip fd-chip-md fd-chip-btn" aria-haspopup="menu" onClick={(e) => setAnchor(e.currentTarget)}>
              <Icon name="indent-increase" />
              Move under…
            </button>
          ) : null}
        </div>
      </div>
      {anchor !== false ? (
        <MenuSheet
          label="Subtask of"
          title="Subtask of"
          value={value}
          options={[{ value: '', label: 'None (top level)' }, ...options.map((t) => ({ value: t.id, label: t.title }))]}
          onPick={pick}
          onClose={() => setAnchor(false)}
          anchor={anchor}
        />
      ) : null}
    </>
  );
}
