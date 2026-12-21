export interface Album {
  id: string;
  name: string;
  /** photos in the album */
  count: number;
  /** thumbnail of the cover (or the newest photo when no cover is set), /api/photos/file/thumb/<key> */
  cover_url: string | null;
  /** epoch ms of the newest photo added, or the album's creation when empty */
  updated: number;
}
export interface Photo {
  id: string;
  album_id: string;
  taken_at: number | null;
  width: number | null;
  height: number | null;
  /** /api/photos/file/display/<key> */
  url: string;
  /** /api/photos/file/thumb/<key> */
  thumb_url: string;
  caption: string | null;
  uploaded_by: string | null;
}
/** GET /api/photos/albums */
export interface AlbumsResponse {
  albums: Album[];
}
/** POST /api/photos/albums and PATCH /api/photos/albums/:id */
export interface AlbumOnlyResponse {
  album: Album;
}
/** GET /api/photos/albums/:id */
export interface AlbumResponse {
  album: Album;
  photos: Photo[];
}
/** POST /api/photos/albums */
export interface CreateAlbumRequest {
  name: string;
}
/** PATCH /api/photos/albums/:id: rename and/or set the cover (a photo in this album; null clears it) */
export interface UpdateAlbumRequest {
  name?: string;
  cover_photo_id?: string | null;
}
/** POST /api/photos/albums/:id/upload: multipart with `display` and `thumb` (WebP or JPEG, resized on the device) and
 *  optional taken_at (epoch ms), width, height, caption. */
export type UploadPhotoResponse =
  | { skipped: false; photo: Photo }
  /** the content hash already exists (in any album); nothing was stored */
  | { skipped: true; id: string };
/** GET /api/photos/screensaver: a shuffled set of photos (use `url`) */
export interface ScreensaverResponse {
  photos: Photo[];
}
/** GET /api/photos/on-this-day?date=YYYY-MM-DD: same month and day in earlier years. `fallback` is true when there were
 *  none and `photos` holds the most recent photo instead. */
export interface OnThisDayResponse {
  date: string;
  photos: Photo[];
  fallback: boolean;
}
/** DELETE /api/photos/albums/:id and DELETE /api/photos/:id */
export interface OkResponse {
  ok: true;
}
