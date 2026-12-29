// Add photos (design/mocks/upload-photos.html). Each photo is decoded and re-encoded on this device: a 1600 px display
// copy and a 400 px thumbnail, WebP (JPEG if the browser can't write WebP). Re-encoding also drops EXIF and GPS.
// Uploads run one at a time to POST /api/photos/albums/:id/upload. Duplicates come back `skipped` and are not stored.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AlbumOnlyResponse, AlbumsResponse, UploadPhotoResponse } from '@fd/shared';
import { Button, Icon, Sheet, SectionLabel, TextField, toast } from '@fd/ui';
import { api, ApiError } from '../../../api.ts';
import { writeFetch } from '../../../net.ts';
import { now } from '../../../clock.ts';
import { refresh, useQuery } from '../../../data.ts';
import { useIsFrame } from '../../../layout.ts';
import { monthYear } from '../../../shell/format.ts';
import type { SheetProps } from '../../../sheets.ts';
import styles from './UploadPhotosSheet.module.css';

const ALBUMS = '/api/photos/albums';
/** Choice value for "New album" (album ids are never this string). */
const NEW = 'new';
const DISPLAY_PX = 1600;
const THUMB_PX = 400;
const QUALITY = 0.85;

type Stage = 'ready' | 'working' | 'added' | 'skipped' | 'failed';
interface Item {
  id: number;
  file: File;
  preview: string;
  stage: Stage;
  /** rough progress for the bar on the tile, 0-100 */
  step: number;
  error?: string;
}
type Source = ImageBitmap | HTMLImageElement;
interface Prepared {
  display: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

/** Scales (w, h) so the long side is at most `max`. Never enlarges. */
function fit(w: number, h: number, max: number): { width: number; height: number } {
  const s = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** createImageBitmap first; an <img> with an object URL when the browser can't decode the file that way. */
async function decode(file: File): Promise<Source> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      /* fall through to <img> */
    }
  }
  const img = new Image();
  img.src = URL.createObjectURL(file);
  await img.decode();
  return img;
}

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

async function encode(src: Source, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas');
  // White under the photo: JPEG has no alpha, and a transparent PNG would otherwise come out black.
  ctx.fillStyle = '#FAF8F3';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, width, height);
  const webp = await toBlob(canvas, 'image/webp');
  if (webp && webp.type === 'image/webp') return webp;
  const jpeg = await toBlob(canvas, 'image/jpeg');
  if (!jpeg) throw new Error('encode failed');
  return jpeg;
}

async function prepare(file: File): Promise<Prepared> {
  const src = await decode(file);
  try {
    const w = src instanceof HTMLImageElement ? src.naturalWidth : src.width;
    const h = src instanceof HTMLImageElement ? src.naturalHeight : src.height;
    if (!w || !h) throw new Error('empty image');
    const d = fit(w, h, DISPLAY_PX);
    const t = fit(w, h, THUMB_PX);
    const display = await encode(src, d.width, d.height);
    const thumb = await encode(src, t.width, t.height);
    return { display, thumb, width: d.width, height: d.height };
  } finally {
    if (src instanceof ImageBitmap) src.close();
    else URL.revokeObjectURL(src.src);
  }
}

async function send(albumId: string, p: Prepared, takenAt: number): Promise<UploadPhotoResponse> {
  const form = new FormData();
  form.append('display', p.display, 'display.webp');
  form.append('thumb', p.thumb, 'thumb.webp');
  form.append('taken_at', String(takenAt));
  form.append('width', String(p.width));
  form.append('height', String(p.height));
  // No JSON content type here: the browser sets the multipart boundary itself.
  const res = await writeFetch(`${ALBUMS}/${encodeURIComponent(albumId)}/upload`, {
    method: 'POST',
    body: form,
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (res.status === 401) {
    location.href = '/signin';
    throw new ApiError(401, 'unauthorized');
  }
  if (!res.ok) {
    let code = 'error';
    try {
      code = ((await res.json()) as { error?: string }).error ?? code;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, code);
  }
  return (await res.json()) as UploadPhotoResponse;
}

function Tile({ item }: { item: Item }) {
  return (
    <div class={item.stage === 'skipped' ? `${styles.th} ${styles.dup}` : styles.th} style={{ backgroundImage: `url(${item.preview})` }} title={item.file.name}>
      {item.stage === 'added' ? (
        <span class={styles.ok}>
          <Icon name="check" />
        </span>
      ) : null}
      {item.stage === 'skipped' ? <span class={styles.dupText}>Skipped (already in album)</span> : null}
      {item.stage === 'failed' ? <span class={styles.err}>{item.error ?? 'Couldn’t upload'}</span> : null}
      {item.stage === 'working' ? (
        <span class={styles.pr}>
          <i style={{ width: `${item.step}%` }} />
        </span>
      ) : null}
    </div>
  );
}

export default function UploadPhotosSheet({ close, album }: SheetProps) {
  const frame = useIsFrame();
  const q = useQuery<AlbumsResponse>(ALBUMS);
  const albums = q.data.value?.albums;
  const preset = typeof album === 'string' ? album : undefined;
  const [choice, setChoice] = useState<string>(preset ?? NEW);
  const [newName, setNewName] = useState(() => monthYear(now()));
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(0); // how many this upload started with: the label (and width) holds while they go
  const seq = useRef(0);
  const previews = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      // Closing the sheet releases the preview URLs. The upload loop does not depend on the sheet, so it runs to the end.
      for (const u of previews.current) URL.revokeObjectURL(u);
    };
  }, []);

  const patch = (id: number, p: Partial<Item>) => setItems((list) => list.map((it) => (it.id === id ? { ...it, ...p } : it)));

  const pick = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []).filter((f) => f.type === '' || f.type.startsWith('image/'));
    const added = files.map((file) => {
      const preview = URL.createObjectURL(file);
      previews.current.push(preview);
      return { id: ++seq.current, file, preview, stage: 'ready' as Stage, step: 0 };
    });
    setItems((list) => [...list, ...added]);
    input.value = ''; // so choosing the same files again still fires change
  };

  const pending = items.filter((it) => it.stage === 'ready' || it.stage === 'failed');
  const working = items.some((it) => it.stage === 'working');
  const allDone = items.length > 0 && pending.length === 0 && !working && !busy;
  const canUpload = pending.length > 0 && !busy && (choice !== NEW || newName.trim() !== '');

  const start = async () => {
    if (!canUpload) return;
    setSending(pending.length);
    setBusy(true);
    let albumId = choice;
    try {
      if (choice === NEW) {
        const created = await api.post<AlbumOnlyResponse>(ALBUMS, { name: newName.trim() });
        albumId = created.album.id;
        void refresh(ALBUMS);
      }
    } catch {
      setBusy(false);
      toast("Couldn’t create the album. Try again.", { kind: 'error' });
      return;
    }

    let added = 0;
    let skipped = 0;
    for (const it of pending) {
      patch(it.id, { stage: 'working', step: 25, error: undefined });
      let prepared: Prepared;
      try {
        prepared = await prepare(it.file);
      } catch {
        patch(it.id, { stage: 'failed', step: 0, error: 'Couldn’t read this photo' });
        continue;
      }
      try {
        patch(it.id, { step: 60 });
        const res = await send(albumId, prepared, it.file.lastModified);
        if (res.skipped) {
          skipped++;
          patch(it.id, { stage: 'skipped', step: 100 });
        } else {
          added++;
          patch(it.id, { stage: 'added', step: 100 });
        }
      } catch (err) {
        const tooBig = err instanceof ApiError && err.status === 413;
        patch(it.id, { stage: 'failed', step: 0, error: tooBig ? 'Too large' : 'Couldn’t upload' });
      }
    }

    void refresh(ALBUMS);
    void refresh(`${ALBUMS}/${encodeURIComponent(albumId)}`);
    void refresh('/api/photos/screensaver');
    setBusy(false);
    if (added || skipped) {
      toast(`Added ${added}${skipped ? ` · ${skipped} already in an album` : ''}`, { kind: 'success' });
    }
  };

  if (frame) {
    // The frame has no camera or photos: add them from a phone instead.
    const url = `/api/qr?text=${encodeURIComponent(location.origin + '/photos')}`;
    return (
      <Sheet title="Add photos" onClose={close} footer={<Button size="lg" variant="ghost" onClick={close}>Close</Button>}>
        <div class={styles.qr}>
          <img src={url} width="220" height="220" alt="QR code that opens Photos on your phone" />
          <p>Scan with your phone to add photos. They show up here once uploaded.</p>
        </div>
      </Sheet>
    );
  }

  const addedCount = items.filter((it) => it.stage === 'added').length;
  const skippedCount = items.filter((it) => it.stage === 'skipped').length;
  const count = busy ? sending : pending.length;
  const label = count === 1 ? 'photo' : 'photos';

  return (
    <Sheet
      title="Add photos"
      size="lg"
      phoneFull
      onClose={close}
      footer={
        <>
          <Button size="lg" variant="ghost" onClick={close}>
            {allDone ? 'Close' : 'Cancel'}
          </Button>
          {allDone ? (
            <Button size="lg" variant="primary" onClick={close}>
              Done
            </Button>
          ) : (
            <Button size="lg" variant="primary" icon="upload" disabled={!canUpload} loading={busy} onClick={() => void start()}>
              {count > 0 ? `Upload ${count} ${label}` : 'Upload'}
            </Button>
          )}
        </>
      }
    >
      <div class={styles.up}>
        <section class={styles.pick}>
          <h3>
            {items.length === 0 ? 'No photos yet' : `${items.length} selected`}
            {addedCount + skippedCount > 0 ? (
              <small>
                {addedCount} added{skippedCount ? `, ${skippedCount} skipped` : ''}
              </small>
            ) : null}
          </h3>
          <div class={styles.grid}>
            {items.map((it) => (
              <Tile key={it.id} item={it} />
            ))}
            <label class={styles.drop}>
              <span>
                <Icon name="plus" />
                Choose photos
              </span>
              <input type="file" multiple accept="image/*" class={styles.input} disabled={busy} onChange={pick} />
            </label>
          </div>
          <p class={styles.note}>
            Photos are resized on this device before upload (a screen-size copy and a thumbnail, WebP), and the date taken is kept for “On this day”. Location (GPS) is removed. Duplicates are skipped.
          </p>
        </section>

        <section class={styles.opts}>
          <SectionLabel>Album</SectionLabel>
          {albums?.map((a) => (
            <button
              key={a.id}
              type="button"
              class={choice === a.id ? `${styles.alb} ${styles.on}` : styles.alb}
              aria-pressed={choice === a.id}
              disabled={busy}
              onClick={() => setChoice(a.id)}
            >
              {a.cover_url ? <img class={styles.cov} src={a.cover_url} alt="" loading="lazy" /> : <span class={styles.cov} />}
              <span class={styles.name}>{a.name}</span>
              <small>{a.count}</small>
            </button>
          ))}
          <button
            type="button"
            class={choice === NEW ? `${styles.alb} ${styles.on}` : styles.alb}
            aria-pressed={choice === NEW}
            disabled={busy}
            onClick={() => setChoice(NEW)}
          >
            <span class={styles.cov}>
              <Icon name="plus" />
            </span>
            <span class={styles.name}>New album</span>
          </button>
          {choice === NEW ? <TextField label="Album name" placeholder="e.g. Fall 2026" maxLength={60} value={newName} onValue={setNewName} disabled={busy} /> : null}
          {q.error.value && !albums ? <p class={styles.note}>Couldn’t load your albums. You can still make a new one.</p> : null}
        </section>
      </div>
    </Sheet>
  );
}
