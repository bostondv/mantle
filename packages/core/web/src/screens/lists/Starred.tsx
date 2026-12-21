// /lists/starred: the open starred tasks of every to-do list, grouped by list in the sidebar's order. Tick, unstar, edit a
// title in place or open the task; no dragging here (the order belongs to each list). "Add a task" opens the add sheet with
// the star already on.
import type { StarredResponse, TaskItem, TaskListInfo } from '@fd/shared';
import { Button, EmptyState, Icon, SectionLabel } from '@fd/ui';
import { today } from '../../clock.ts';
import { useQuery } from '../../data.ts';
import { openSheet } from '../../sheets.ts';
import { ItemRow } from './ItemRow.tsx';
import { RowsSkeleton } from './RowsSkeleton.tsx';
import { STARRED } from './itemOps.ts';
import { colour } from './Picker.tsx';
import { byDue, byOrder } from './todo.ts';
import styles from './Lists.module.css';

export function StarredPanel({
  lists,
  count,
  phone,
}: {
  lists: TaskListInfo[];
  count: number;
  phone: boolean;
}) {
  const q = useQuery<StarredResponse>(STARRED);
  const now = today();
  const items = q.data.value?.items;
  const groups = lists
    .map((l) => ({ list: l, items: (items ?? []).filter((i: TaskItem) => i.list_id === l.id && !i.completed).sort(l.sort === 'due' ? byDue : byOrder) }))
    .filter((g) => g.items.length > 0);
  return (
    <section class={styles.panel}>
      {phone ? null : (
        <div class={styles.ph}>
          <h2>
            <span class={`${styles.titleEmoji} ${styles.starTitle}`} aria-hidden="true">
              <Icon name="star" />
            </span>
            Starred
            {items ? <small>{count === 1 ? '1 task' : `${count} tasks`}</small> : null}
          </h2>
          <Button size="sm" icon="plus" onClick={() => openSheet('add-task', { starred: true })}>
            Add a task
          </Button>
        </div>
      )}
      {items ? (
        <>
          {phone ? (
            <ul class={styles.items}>
              <li class={styles.addLi}>
              <button type="button" class={styles.addRow} onClick={() => openSheet('add-task', { starred: true })}>
                <span class={styles.ring}>
                  <Icon name="plus" />
                </span>
                Add a task
              </button>
              </li>
            </ul>
          ) : null}
          {groups.length === 0 ? (
            <EmptyState icon="star" title="Nothing starred">
              Star a task on a to-do list and it shows up here.
            </EmptyState>
          ) : (
            groups.map((g) => (
              <div key={g.list.id}>
                <div class={styles.sect}>
                  {g.list.emoji ? <span class={styles.sectEmoji} aria-hidden="true">{g.list.emoji}</span> : null}
                  <SectionLabel>{g.list.title}</SectionLabel>
                </div>
                <ul class={styles.items} style={colour(g.list.color)}>
                  {g.items.map((item) => (
                    <ItemRow key={item.id} item={item} kind="todo" today={now} />
                  ))}
                </ul>
              </div>
            ))
          )}
          {groups.length > 0 ? <p class={styles.hint}>Starred tasks from every to-do list.</p> : null}
        </>
      ) : q.error.value ? (
        <EmptyState icon="wifi" title="Couldn’t load the starred tasks">
          Check your connection and try again.
        </EmptyState>
      ) : (
        <RowsSkeleton />
      )}
    </section>
  );
}

