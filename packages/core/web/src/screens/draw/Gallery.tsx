// Drawings (shared with the family): thumbnails, newest first. Open one to see it in full, draw on it, or delete it.
import { useState } from 'preact/hooks';
import type { Drawing, DrawingsResponse } from '@fd/shared';
import { Button, EmptyState, Sheet, Skeleton, confirmSheet, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, useQuery } from '../../data.ts';
import { useLayout } from '../../layout.ts';
import { navigate } from '../../router.ts';
import { shortDate } from '../../shell/format.ts';
import { ShowMore } from '../../lib/ShowMore.tsx';
import { useIncremental } from '../../lib/useIncremental.ts';
import { usePageHeader } from '../../shell/header.ts';
import styles from './Gallery.module.css';

const DRAWINGS = '/api/drawings';

export default function Gallery() {
  const phone = useLayout() === 'phone';
  usePageHeader({ title: 'Drawings' });
  const q = useQuery<DrawingsResponse>(DRAWINGS);
  const [open, setOpen] = useState<Drawing | null>(null);
  const list = q.data.value?.drawings;
  // thumbnails are small: 48 fill a screen or two at every size
  const inc = useIncremental(list?.length ?? 0, { first: 48, step: 48, ready: !!list });

  const close = () => {
    setOpen(null);
  };

  const remove = async (d: Drawing) => {
    const ok = await confirmSheet({ title: 'Delete this drawing?', body: "This can't be undone.", confirmLabel: 'Delete' });
    if (!ok) return;
    close();
    try {
      await mutate<void, DrawingsResponse>({
        optimistic: { [DRAWINGS]: (cur) => ({ drawings: (cur?.drawings ?? []).filter((x) => x.id !== d.id) }) },
        request: () => api.del(`/api/drawings/${encodeURIComponent(d.id)}`),
      });
      toast('Drawing deleted');
    } catch {
      toast("Couldn’t delete that. Try again.", { kind: 'error' });
    }
  };

  return (
    <div class={styles.wrap}>
      {phone ? null : (
        <div class={styles.toolbar}>
          <Button variant="primary" icon="brush" onClick={() => navigate('/draw')}>
            New drawing
          </Button>
        </div>
      )}

      {list ? (
        list.length === 0 ? (
          <EmptyState icon="brush" title="No drawings yet" action={<Button variant="primary" icon="brush" onClick={() => navigate('/draw')}>New drawing</Button>}>
            Draw something and save it. It shows up here for everyone.
          </EmptyState>
        ) : (
          <div class={styles.grid}>
            {list.slice(0, inc.count).map((d) => (
              <button key={d.id} type="button" class={styles.tile} onClick={() => setOpen(d)} aria-label={`Drawing from ${shortDate(d.created_at)}`}>
                <img src={d.thumb_url} alt="" loading="lazy" decoding="async" />
                <small>{shortDate(d.created_at)}</small>
              </button>
            ))}
            <ShowMore inc={inc} />
          </div>
        )
      ) : q.error.value ? (
        <EmptyState icon="wifi" title="Couldn’t load drawings" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <div class={styles.grid} aria-busy="true">
          <Skeleton height={150} radius={14} />
          <Skeleton height={150} radius={14} />
          <Skeleton height={150} radius={14} />
        </div>
      )}

      {open ? (
        <Sheet
          title={`Drawing from ${shortDate(open.created_at)}`}
          size="lg"
          onClose={close}
          footer={
            <>
                <Button size="lg" variant="ghost" icon="trash-2" onClick={() => void remove(open)}>
                  Delete
                </Button>
                <Button size="lg" variant="primary" icon="brush" onClick={() => navigate(`/draw?from=${encodeURIComponent(open.id)}`)}>
                  Draw on this
                </Button>
            </>
          }
        >
          <img class={styles.full} src={open.image_url} alt={`Drawing from ${shortDate(open.created_at)}`} />
        </Sheet>
      ) : null}
    </div>
  );
}
