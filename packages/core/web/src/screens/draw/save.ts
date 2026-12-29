// Saving a drawing: the picture is painted at up to 2048 px on its long side, a 400 px thumbnail is made from it, and
// both go up as PNG in one multipart request. The Worker checks the PNG bytes and the size limits.
import type { Drawing, UploadDrawingResponse } from '@fd/shared';
import { ApiError } from '../../api.ts';
import { writeFetch } from '../../net.ts';
import { paintAll, type Stroke } from './paint.ts';

const SAVE_PX = 2048;
const THUMB_PX = 400;

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/png'));
}

/** The picture as PNG blobs: the full image and a thumbnail. `cssW`/`cssH` are the size the strokes were drawn at. */
export async function exportPng(strokes: Stroke[], cssW: number, cssH: number, bg: HTMLImageElement | null) {
  const s = Math.min(1, SAVE_PX / Math.max(cssW, cssH));
  const W = Math.max(1, Math.round(cssW * s));
  const H = Math.max(1, Math.round(cssH * s));
  const full = document.createElement('canvas');
  full.width = W;
  full.height = H;
  const ctx = full.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas');
  paintAll(ctx, strokes, W, H, W / cssW, bg, bg ? { w: bg.naturalWidth, h: bg.naturalHeight } : undefined);

  const t = Math.min(1, THUMB_PX / Math.max(W, H));
  const tw = Math.max(1, Math.round(W * t));
  const th = Math.max(1, Math.round(H * t));
  const small = document.createElement('canvas');
  small.width = tw;
  small.height = th;
  const sctx = small.getContext('2d');
  if (!sctx) throw new Error('no 2d canvas');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(full, 0, 0, tw, th);

  return { image: await toPng(full), thumb: await toPng(small), width: W, height: H };
}

/** Uploads one drawing. Throws ApiError on a refusal (too large, not a PNG, network). */
export async function uploadDrawing(image: Blob, thumb: Blob, width: number, height: number): Promise<Drawing> {
  const form = new FormData();
  form.append('image', image, 'drawing.png');
  form.append('thumb', thumb, 'thumb.png');
  form.append('width', String(width));
  form.append('height', String(height));
  // No JSON content type here: the browser sets the multipart boundary itself.
  const res = await writeFetch('/api/drawings', { method: 'POST', body: form, credentials: 'same-origin', headers: { accept: 'application/json' } });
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
  return ((await res.json()) as UploadDrawingResponse).drawing;
}
