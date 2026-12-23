// One album (/photos/:album): thumbnail grid, full-screen viewer with prev/next and swipe, rename and delete.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AlbumOnlyResponse, AlbumResponse, Photo } from '@fd/shared';
import { Button, EmptyState, Icon, Sheet, Skeleton, TextField, toast } from '@fd/ui';
import { api } from '../../api.ts';
import { mutate, refresh, useQuery } from '../../data.ts';
import { timezone } from '../../clock.ts';
import { useLayout } from '../../layout.ts';
import { navigate, current } from '../../router.ts';
import { ShowMore } from '../../lib/ShowMore.tsx';
import { useIncremental } from '../../lib/useIncremental.ts';
import { usePageHeader } from '../../shell/header.ts';
import { openSheet } from '../../sheets.ts';
import styles from './Album.module.css';

const ALBUMS = '/api/photos/albums';
/** Horizontal swipe distance (px) that turns the page in the viewer. */
const SWIPE_PX = 50;

function takenLabel(ts: number | null): string {
  if (ts === null) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, month: 'short', day: 'numeric', year: 'numeric' }).format(ts);
}

function RenameAlbum({ id, name, close }: { id: string; name: string; close: () => void }) {
  const [value, setValue] = useState(name);
  const trimmed = value.trim();
  const key = `${ALBUMS}/${encodeURIComponent(id)}`;
  const save = async () => {
    if (!trimmed || trimmed === name) return;
    close();
    try {
      await mutate<AlbumOnlyResponse, AlbumResponse>({
        optimistic: { [key]: (cur) => ({ ...cur!, album: { ...cur!.album, name: trimmed } }) },
        request: () => api.patch<AlbumOnlyResponse>(key, { name: trimmed }),
        invalidate: [key, ALBUMS],
      });
    } catch {
      toast("Couldn’t rename the album", { kind: 'error' });
    }
  };
  return (
    <Sheet
      title="Rename album"
      onClose={close}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="primary" disabled={!trimmed || trimmed === name} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <TextField label="Album name" maxLength={60} value={value} onValue={setValue} />
    </Sheet>
  );
}

export default function Album() {
  const id = current.value.params.album ?? '';
  const q = useQuery<AlbumResponse>(`${ALBUMS}/${encodeURIComponent(id)}`);
  const data = q.data.value;
  const album = data?.album;
  const photos = data?.photos ?? [];
  const phone = useLayout() === 'phone';
  // the grid draws 60 thumbnails (3 screens on a phone, 1-2 wide) and adds more near the end; the viewer pages through all of them
  const inc = useIncremental(photos.length, { first: 60, step: 60, ready: !!data });
  const [viewId, setViewId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deletingAlbum, setDeletingAlbum] = useState(false);
  const [removingAlbum, setRemovingAlbum] = useState(false);
  // Phone: no toolbar. Add photos is the + menu's (it knows the open album); Rename and Delete are top-bar icons.
  usePageHeader({
    title: album?.name ?? 'Album',
    back: '/photos',
    phoneActions: album
      ? [
          { icon: 'pencil', label: 'Rename album', haspopup: 'dialog', onClick: () => setRenaming(true) },
          { icon: 'trash-2', label: 'Delete album', haspopup: 'dialog', loading: removingAlbum, onClick: () => setDeletingAlbum(true) },
        ]
      : undefined,
  });
  const [deletingPhoto, setDeletingPhoto] = useState<Photo | null>(null);
  const touchX = useRef(0);

  const key = `${ALBUMS}/${encodeURIComponent(id)}`;
  const index = viewId === null ? -1 : photos.findIndex((p) => p.id === viewId);
  const viewing = index >= 0 ? photos[index] : null;

  // Keyboard in the viewer: arrows turn the page, Esc closes it. A layout effect re-binds the listener in the same commit as each
  // render, so a key pressed right after a turn sees the new page (a passive effect could still hold the old one for a frame).
  useLayoutEffect(() => {
    if (!viewing || deletingPhoto) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewId(null);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Neighbours' display copies are fetched ahead of the swipe.
  useEffect(() => {
    if (index < 0) return;
    for (const n of [photos[index - 1], photos[index + 1]]) if (n) new Image().src = n.url;
  }, [index]);

  function step(d: number) {
    const next = photos[index + d];
    if (next) setViewId(next.id);
  }

  const removePhoto = async (p: Photo) => {
    setDeletingPhoto(null);
    const i = photos.findIndex((x) => x.id === p.id);
    // Move the viewer to the next photo (or the previous one, or close) before the row disappears.
    if (viewId === p.id) setViewId(photos[i + 1]?.id ?? photos[i - 1]?.id ?? null);
    try {
      await mutate<unknown, AlbumResponse>({
        optimistic: {
          [key]: (cur) => ({
            album: { ...cur!.album, count: cur!.album.count - 1 },
            photos: cur!.photos.filter((x) => x.id !== p.id),
          }),
        },
        request: () => api.del(`/api/photos/${encodeURIComponent(p.id)}`),
        invalidate: [key, ALBUMS],
      });
      toast('Photo deleted');
    } catch {
      toast("Couldn’t delete that photo", { kind: 'error' });
      void refresh(key);
    }
  };

  const deleteAlbum = async () => {
    setDeletingAlbum(false);
    setRemovingAlbum(true);
    try {
      await api.del(key);
      void refresh(ALBUMS);
      toast(`Deleted ${album?.name ?? 'album'}`);
      navigate('/photos', { replace: true });
    } catch {
      setRemovingAlbum(false);
      toast("Couldn’t delete the album", { kind: 'error' });
    }
  };

  if (!data) {
    return q.error.value ? (
      <EmptyState icon="wifi" title="Couldn’t load this album" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
        Check your connection and try again.
      </EmptyState>
    ) : (
      <div class={styles.wrap} aria-busy="true">
        <Skeleton height={44} width="50%" />
        <div class={styles.grid}>
          <Skeleton height={120} radius={12} />
          <Skeleton height={120} radius={12} />
          <Skeleton height={120} radius={12} />
        </div>
      </div>
    );
  }

  return (
    <div class={styles.wrap}>
      {phone ? null : (
        <div class={styles.toolbar}>
          <Button variant="primary" icon="plus" onClick={() => openSheet('upload-photos', { album: id })}>
            Add photos
          </Button>
          <span class={styles.grow} />
          <Button variant="ghost" icon="pencil" onClick={() => setRenaming(true)}>
            Rename
          </Button>
          <Button variant="ghost" icon="trash-2" loading={removingAlbum} onClick={() => setDeletingAlbum(true)}>
            Delete album
          </Button>
        </div>
      )}

      {photos.length === 0 ? (
        <EmptyState icon="image" title="No photos in this album" action={<Button variant="primary" icon="plus" onClick={() => openSheet('upload-photos', { album: id })}>Add photos</Button>}>
          Photos you add show up here.
        </EmptyState>
      ) : (
        <div class={styles.grid}>
          {photos.slice(0, inc.count).map((p, i) => (
            <button key={p.id} type="button" class={styles.cell} onClick={() => setViewId(p.id)} aria-label={p.caption ?? `Photo ${i + 1} of ${photos.length}`}>
              <img src={p.thumb_url} alt="" loading="lazy" decoding="async" />
            </button>
          ))}
          <ShowMore inc={inc} />
        </div>
      )}

      {viewing ? (
        <div
          class={styles.viewer}
          role="dialog"
          aria-modal="true"
          aria-label={`${album?.name ?? 'Album'}, photo ${index + 1} of ${photos.length}`}
          onTouchStart={(e) => (touchX.current = e.touches[0]!.clientX)}
          onTouchEnd={(e) => {
            const dx = e.changedTouches[0]!.clientX - touchX.current;
            if (Math.abs(dx) > SWIPE_PX) step(dx < 0 ? 1 : -1);
          }}
        >
          <div class={styles.bar}>
            <button type="button" class={styles.vbtn} onClick={() => setViewId(null)} aria-label="Close photo" autoFocus>
              <Icon name="x" />
            </button>
            <span class={styles.count}>
              {index + 1} / {photos.length}
            </span>
            <span class={styles.grow} />
            <button type="button" class={styles.vbtn} onClick={() => setDeletingPhoto(viewing)} aria-label="Delete photo">
              <Icon name="trash-2" />
            </button>
          </div>
          <div class={styles.stage}>
            <img key={viewing.id} src={viewing.url} alt={viewing.caption ?? ''} decoding="async" />
            {index > 0 ? (
              <button type="button" class={`${styles.vbtn} ${styles.prev}`} onClick={() => step(-1)} aria-label="Previous photo">
                <Icon name="chevron-left" />
              </button>
            ) : null}
            {index < photos.length - 1 ? (
              <button type="button" class={`${styles.vbtn} ${styles.next}`} onClick={() => step(1)} aria-label="Next photo">
                <Icon name="chevron-right" />
              </button>
            ) : null}
          </div>
          <div class={styles.foot}>
            {viewing.caption ? <b>{viewing.caption}</b> : null}
            <small>{takenLabel(viewing.taken_at)}</small>
          </div>
        </div>
      ) : null}

      {renaming && album ? <RenameAlbum id={id} name={album.name} close={() => setRenaming(false)} /> : null}

      {deletingAlbum ? (
        <Sheet
          title={`Delete ${album?.name ?? 'album'}?`}
          onClose={() => setDeletingAlbum(false)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setDeletingAlbum(false)}>
                Cancel
              </Button>
              <Button size="lg" variant="danger" onClick={() => void deleteAlbum()}>
                Delete album
              </Button>
            </>
          }
        >
          <p class={styles.confirm}>
            This removes the album and its {photos.length} {photos.length === 1 ? 'photo' : 'photos'} for everyone. It can’t be undone.
          </p>
        </Sheet>
      ) : null}

      {deletingPhoto ? (
        <Sheet
          title="Delete this photo?"
          onClose={() => setDeletingPhoto(null)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setDeletingPhoto(null)}>
                Cancel
              </Button>
              <Button size="lg" variant="danger" onClick={() => void removePhoto(deletingPhoto)}>
                Delete photo
              </Button>
            </>
          }
        >
          <p class={styles.confirm}>It is removed from this album and from the screensaver. It can’t be undone.</p>
        </Sheet>
      ) : null}
    </div>
  );
}
