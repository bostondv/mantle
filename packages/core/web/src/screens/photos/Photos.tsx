// Photos (design/mocks/photos.html): one tile per album with its cover, name and count.
import { useState } from 'preact/hooks';
import type { AlbumOnlyResponse, AlbumsResponse } from '@fd/shared';
import { Button, EmptyState, Icon, Sheet, Skeleton, TextField, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { refresh, useQuery } from '../../data.ts';
import { useLayout } from '../../layout.ts';
import { usePageHeader } from '../../shell/header.ts';
import { openSheet } from '../../sheets.ts';
import styles from './Photos.module.css';

const ALBUMS = '/api/photos/albums';

function NewAlbum({ close }: { close: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();

  const create = async () => {
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await api.post<AlbumOnlyResponse>(ALBUMS, { name: trimmed });
      close();
      toast(`Created ${trimmed}`);
      void refresh(ALBUMS);
    } catch {
      setBusy(false);
      toast("Couldn’t create the album. Try again.", { kind: 'error' });
    }
  };

  return (
    <Sheet
      title="New album"
      onClose={close}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button size="lg" variant="primary" disabled={!trimmed} loading={busy} onClick={() => void create()}>
            Create album
          </Button>
        </>
      }
    >
      <TextField label="Album name" placeholder="e.g. Fall 2026" maxLength={60} value={name} onValue={setName} />
    </Sheet>
  );
}

export default function Photos() {
  const phone = useLayout() === 'phone';
  const q = useQuery<AlbumsResponse>(ALBUMS);
  const [creating, setCreating] = useState(false);
  // Phone: no toolbar. Add photos is the + menu's; New album and Slideshow are top-bar icons.
  usePageHeader({
    title: 'Photos',
    phoneActions: [
      { icon: 'folder-plus', label: 'New album', haspopup: 'dialog', onClick: () => setCreating(true) },
      { icon: 'play', label: 'Slideshow', href: '/screensaver' },
    ],
  });
  const albums = q.data.value?.albums;

  return (
    <div class={styles.wrap}>
      {phone ? null : (
        <div class={styles.toolbar}>
          <Button icon="plus" onClick={() => setCreating(true)}>
            New album
          </Button>
          <Button icon="plus" onClick={() => openSheet('upload-photos')}>
            Add photos
          </Button>
          <span class={styles.grow} />
          <Button variant="dark" icon="play" href="/screensaver">
            Slideshow
          </Button>
        </div>
      )}

      {albums ? (
        albums.length === 0 ? (
          <EmptyState icon="image" title="No albums yet" action={<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>New album</Button>}>
            Make an album for a trip, a season or a year, then add photos to it.
          </EmptyState>
        ) : (
          <div class={styles.grid}>
            {albums.map((a) => (
              <a key={a.id} class={styles.tile} href={`/photos/${encodeURIComponent(a.id)}`}>
                {a.cover_url ? <img src={a.cover_url} alt="" loading="lazy" decoding="async" /> : <span class={styles.none}><Icon name="image" /></span>}
                <span class={styles.cap}>
                  <b>{a.name}</b>
                  <small>
                    {a.count} {a.count === 1 ? 'photo' : 'photos'}
                  </small>
                </span>
              </a>
            ))}
          </div>
        )
      ) : q.error.value ? (
        <EmptyState icon="wifi" title="Couldn’t load photos" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
          Check your connection and try again.
        </EmptyState>
      ) : (
        <div class={styles.grid} aria-busy="true">
          <Skeleton height={200} radius={14} />
          <Skeleton height={200} radius={14} />
          <Skeleton height={200} radius={14} />
          <Skeleton height={200} radius={14} />
        </div>
      )}

      {creating ? <NewAlbum close={() => setCreating(false)} /> : null}
    </div>
  );
}
