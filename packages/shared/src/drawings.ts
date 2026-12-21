/** Drawings: PNGs saved from the canvas, shared with everyone. Images are served by the Worker, never public. */

export interface Drawing {
  id: string;
  title: string | null;
  width: number;
  height: number;
  /** /api/drawings/:id/image (the full PNG) */
  image_url: string;
  /** /api/drawings/:id/thumb (a PNG of at most 400 px) */
  thumb_url: string;
  created_by: string | null;
  created_at: number;
}

/** GET /api/drawings: newest first */
export interface DrawingsResponse {
  drawings: Drawing[];
}

/** POST /api/drawings: multipart with `image` (PNG, <= 4 MB), `thumb` (PNG, <= 512 KB), `width` and `height` (px). */
export interface UploadDrawingResponse {
  drawing: Drawing;
}
