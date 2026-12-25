// Sync > Lists you sync: for each of the app's lists, the task list it goes to. Yours alone: another adult picks their own.
import type { ListsResponse, MySyncsResponse } from '@fd/shared';
import { api } from '../../../api.ts';
import { useQuery } from '../../../data.ts';
import { ago } from '../../../shell/format.ts';
import { LISTS, MY_SYNCS, NEW_LIST_CHOICE, places, saveSync, taskChoices, toBind, useTasklists } from '../common.ts';
import type { PageProps } from '../pages.ts';
import { FailedRow, Group, LoadingRows, Nothing, SelectRow } from '../rows.tsx';
import rows from '../rows.module.css';

export default function SyncLists({ connected, canSync }: PageProps) {
  const lists = useQuery<ListsResponse>(LISTS, { poll: false });
  const mine = useQuery<MySyncsResponse>(MY_SYNCS, { poll: false });
  const tasklists = useTasklists(connected);
  const all = lists.data.value?.lists;
  const syncs = mine.data.value;
  const tasks = taskChoices(tasklists.data.value);

  return (
    <Group
      note={
        canSync === false ? (
          <>
            Connect an account under <a href="/settings/sync">Sync</a> to choose where these go.
          </>
        ) : (
          'Changes go both ways. If you stop syncing a list, its Google copy stays.'
        )
      }
    >
      {all && syncs ? (
        all.length ? (
          all.map((l) => {
            const s = syncs.lists.find((x) => x.list_id === l.id);
            const value = s?.google_list_id ?? '';
            return (
              <SelectRow
                key={l.id}
                lead={l.emoji ? <span class={rows.emoji}>{l.emoji}</span> : 'list'}
                title={l.title}
                sub={s ? s.status === 'active' ? s.last_pulled_at === null ? 'Not synced yet' : `Last synced ${ago(s.last_pulled_at)}` : <span class={rows.bad}>{s.error ?? 'Paused'}</span> : undefined}
                value={value}
                disabled={!canSync}
                options={places(value, canSync ? 'Don’t sync' : 'Not synced', [NEW_LIST_CHOICE, ...tasks], 'A Google list')}
                onValue={(v) =>
                  void saveSync(
                    (cur) => ({
                      ...cur,
                      lists: [
                        ...cur.lists.filter((x) => x.list_id !== l.id),
                        ...(v ? [{ list_id: l.id, title: l.title, google_list_id: v, status: 'active' as const, error: null, last_pulled_at: null }] : []),
                      ],
                    }),
                    () => (v ? api.put(`${LISTS}/${encodeURIComponent(l.id)}/syncs/me`, toBind(v)) : api.del(`${LISTS}/${encodeURIComponent(l.id)}/syncs/me`)),
                    v ? `${l.title} is syncing` : `${l.title} stopped syncing`,
                  )
                }
              />
            );
          })
        ) : (
          <Nothing>No lists yet. Make one in Lists.</Nothing>
        )
      ) : lists.error.value || mine.error.value ? (
        <FailedRow what="your lists" retry={() => void Promise.all([lists.refresh(), mine.refresh()])} />
      ) : (
        <LoadingRows n={6} />
      )}
    </Group>
  );
}
