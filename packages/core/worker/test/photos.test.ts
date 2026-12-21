import { beforeAll, describe, expect, it } from 'vitest';
import type { AlbumOnlyResponse, AlbumResponse, AlbumsResponse, OnThisDayResponse, ScreensaverResponse, UploadPhotoResponse } from '@fd/shared';
import { getDb } from '../src/db/index.ts';
import { albums, photos } from '../src/db/schema.ts';
import { DISPLAY_MAX_BYTES, THUMB_MAX_BYTES } from '../src/photos/image.ts';
import { anonRequest, env, signedInRequest, type SignedIn } from './helpers.ts';

/** Bytes with a real JPEG signature (the Worker checks magic bytes only; nothing decodes the image). */
function fakeJpeg(seed: number, size = 2048): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 0xff;
  b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00], 0);
  b.set([0xff, 0xd9], size - 2);
  return b;
}

/** Bytes with a RIFF....WEBP signature. */
function fakeWebp(seed: number, size = 2048): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 17 + seed) & 0xff;
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8);
  return b;
}

async function hashOf(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

/**
 * Multipart body for the upload route. The body and its boundary come from one Response, so the content type sent
 * with it matches (a FormData body gets a new boundary every time it is serialized).
 */
async function uploadInit(display: Uint8Array, thumb: Uint8Array, extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set('display', new File([display.slice()], 'display.bin'));
  form.set('thumb', new File([thumb.slice()], 'thumb.bin'));
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  const multipart = new Response(form);
  return { method: 'POST', body: await multipart.arrayBuffer(), headers: { 'content-type': multipart.headers.get('content-type')! } };
}

const SEED_ALBUM = 'alb-test';
const SEED_PHOTO = 'a1b2c3d4e5f60718';
const JPEG_SEED = 1;
const WEBP_SEED = 2;

let as: SignedIn;
let jpegId = '';
let webpId = '';

describe('photos', () => {
  beforeAll(async () => {
    as = await signedInRequest();
    const db = getDb(env.DB);
    await db.insert(albums).values({ id: SEED_ALBUM, name: 'Seed album', created_at: Date.UTC(2024, 0, 1), created_by: 'morgan' });
    // Taken 2021-10-12 14:20 in America/Toronto: an earlier year on the same day as the 2026-10-12 mock "now".
    await db.insert(photos).values({
      id: SEED_PHOTO,
      album_id: SEED_ALBUM,
      taken_at: Date.UTC(2021, 9, 12, 18, 20),
      width: 1200,
      height: 800,
      display_key: `display/${SEED_PHOTO}.jpg`,
      thumb_key: `thumb/${SEED_PHOTO}.jpg`,
      uploaded_by: 'jamie',
      created_at: Date.UTC(2021, 9, 12, 18, 20),
      caption: 'The coast',
    });
  });

  it('lists albums with count, cover thumbnail and updated time', async () => {
    const body = await as.json<AlbumsResponse>(await as.get('/api/photos/albums'));
    const seed = body.albums.find((a) => a.id === SEED_ALBUM);
    expect(seed).toEqual({
      id: SEED_ALBUM,
      name: 'Seed album',
      count: 1,
      cover_url: `/api/photos/file/thumb/${SEED_PHOTO}.jpg`,
      updated: Date.UTC(2021, 9, 12, 18, 20),
    });
  });

  it('creates, renames and deletes an album', async () => {
    const created = await as.json<AlbumOnlyResponse>(await as.post('/api/photos/albums', { name: '  Trip  ' }));
    expect(created.album.name).toBe('Trip');
    expect(created.album.count).toBe(0);
    expect(created.album.cover_url).toBeNull();

    const renamed = await as.json<AlbumOnlyResponse>(await as.patch(`/api/photos/albums/${created.album.id}`, { name: 'Trip 2' }));
    expect(renamed.album.name).toBe('Trip 2');

    expect((await as.del(`/api/photos/albums/${created.album.id}`)).status).toBe(200);
    expect((await as.get(`/api/photos/albums/${created.album.id}`)).status).toBe(404);
  });

  it('validates album bodies with zod', async () => {
    expect((await as.post('/api/photos/albums', { name: '   ' })).status).toBe(400);
    expect((await as.post('/api/photos/albums', {})).status).toBe(400);
  });

  it('uploads a JPEG display copy and thumbnail, then skips the same photo', async () => {
    const display = fakeJpeg(JPEG_SEED);
    const thumb = fakeJpeg(JPEG_SEED + 100, 512);
    jpegId = await hashOf(display);

    const res = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(display, thumb, {
      taken_at: String(Date.UTC(2025, 9, 12, 16, 0)),
      width: '1200',
      height: '800',
      caption: 'Lake dock',
    }));
    expect(res.status).toBe(201);
    const body = await as.json<UploadPhotoResponse>(res);
    expect(body.skipped).toBe(false);
    if (body.skipped) throw new Error('unexpected skip');
    expect(body.photo.id).toBe(jpegId);
    expect(body.photo.url).toBe(`/api/photos/file/display/${jpegId}.jpg`);
    expect(body.photo.thumb_url).toBe(`/api/photos/file/thumb/${jpegId}.jpg`);
    expect(body.photo.width).toBe(1200);
    expect(body.photo.caption).toBe('Lake dock');
    expect(body.photo.uploaded_by).toBe('morgan');

    const stored = await env.PHOTOS.head(`display/${jpegId}.jpg`);
    expect(stored?.httpMetadata?.contentType).toBe('image/jpeg');
    expect(await env.PHOTOS.head(`thumb/${jpegId}.jpg`)).not.toBeNull();

    const again = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(display, thumb));
    expect(again.status).toBe(200);
    expect(await as.json<UploadPhotoResponse>(again)).toEqual({ skipped: true, id: jpegId });
  });

  it('uploads a WebP photo and keeps its own extension', async () => {
    const display = fakeWebp(WEBP_SEED);
    const thumb = fakeWebp(WEBP_SEED + 100, 512);
    webpId = await hashOf(display);
    const res = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(display, thumb));
    expect(res.status).toBe(201);
    const body = await as.json<UploadPhotoResponse>(res);
    expect(body.skipped).toBe(false);
    if (body.skipped) throw new Error('unexpected skip');
    expect(body.photo.url).toBe(`/api/photos/file/display/${webpId}.webp`);
    expect((await env.PHOTOS.head(`display/${webpId}.webp`))?.httpMetadata?.contentType).toBe('image/webp');
  });

  it('rejects files whose bytes are not WebP, JPEG or PNG', async () => {
    const text = new TextEncoder().encode('<html><script>alert(1)</script></html>'.padEnd(600, ' '));
    const res = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(text, fakeJpeg(5, 512)));
    expect(res.status).toBe(400);
    expect(await as.json<{ error: string }>(res)).toEqual({ error: 'unsupported_type' });

    const badThumb = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(fakeJpeg(6), text));
    expect(badThumb.status).toBe(400);
  });

  it('rejects oversized display and thumbnail files with 413', async () => {
    const big = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(fakeJpeg(7, DISPLAY_MAX_BYTES + 1), fakeJpeg(7, 512)));
    expect(big.status).toBe(413);
    const bigThumb = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, await uploadInit(fakeJpeg(8), fakeJpeg(8, THUMB_MAX_BYTES + 1)));
    expect(bigThumb.status).toBe(413);
  });

  it('returns 404 for an unknown album and requires both files', async () => {
    expect((await as.fetch('/api/photos/albums/nope/upload', await uploadInit(fakeJpeg(9), fakeJpeg(9, 512)))).status).toBe(404);
    const form = new FormData();
    form.set('display', new File([fakeJpeg(9).slice()], 'd.jpg'));
    const multipart = new Response(form);
    const res = await as.fetch(`/api/photos/albums/${SEED_ALBUM}/upload`, {
      method: 'POST',
      body: await multipart.arrayBuffer(),
      headers: { 'content-type': multipart.headers.get('content-type')! },
    });
    expect(res.status).toBe(400);
  });

  it('serves stored bytes with type, nosniff, caching and ETag headers', async () => {
    const display = fakeJpeg(JPEG_SEED);
    const res = await as.get(`/api/photos/file/display/${jpegId}.jpg`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(res.headers.get('etag')).toBeTruthy();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(display);

    const webp = await as.get(`/api/photos/file/thumb/${webpId}.webp`);
    expect(webp.status).toBe(200);
    expect(webp.headers.get('content-type')).toBe('image/webp');

    const notModified = await as.get(`/api/photos/file/display/${jpegId}.jpg`, { headers: { 'if-none-match': res.headers.get('etag')! } });
    expect(notModified.status).toBe(304);
  });

  it('404s for missing or malformed photo keys', async () => {
    expect((await as.get('/api/photos/file/display/0000000000000000.jpg')).status).toBe(404);
    expect((await as.get(`/api/photos/file/original/${jpegId}.jpg`)).status).toBe(404);
    expect((await as.get('/api/photos/file/display/..%2Fsecret.jpg')).status).toBe(404);
  });

  it('requires a session for every photo path', async () => {
    expect((await anonRequest(`/api/photos/file/display/${jpegId}.jpg`)).status).toBe(401);
    expect((await anonRequest(`/api/photos/file/thumb/${webpId}.webp`)).status).toBe(401);
    expect((await anonRequest('/api/photos/albums')).status).toBe(401);
    expect((await anonRequest('/api/photos/screensaver')).status).toBe(401);
    expect((await anonRequest('/api/photos/on-this-day')).status).toBe(401);
  });

  it('shows an album with its photos in taken order and their URLs', async () => {
    const body = await as.json<AlbumResponse>(await as.get(`/api/photos/albums/${SEED_ALBUM}`));
    expect(body.album.count).toBe(3);
    expect(body.photos.map((p) => p.id)).toEqual([SEED_PHOTO, jpegId, webpId]);
    const jpeg = body.photos.find((p) => p.id === jpegId)!;
    expect(jpeg.url).toBe(`/api/photos/file/display/${jpegId}.jpg`);
    expect(jpeg.thumb_url).toBe(`/api/photos/file/thumb/${jpegId}.jpg`);
    expect(jpeg.taken_at).toBe(Date.UTC(2025, 9, 12, 16, 0));
    expect((await as.get(`/api/photos/albums/missing`)).status).toBe(404);
  });

  it('sets the album cover only to a photo in that album', async () => {
    const bad = await as.patch(`/api/photos/albums/${SEED_ALBUM}`, { cover_photo_id: 'not-in-album' });
    expect(bad.status).toBe(400);
    const ok = await as.json<AlbumOnlyResponse>(await as.patch(`/api/photos/albums/${SEED_ALBUM}`, { cover_photo_id: jpegId }));
    expect(ok.album.cover_url).toBe(`/api/photos/file/thumb/${jpegId}.jpg`);
  });

  it('on this day: same month and day in earlier years, else the most recent photo', async () => {
    const hit = await as.json<OnThisDayResponse>(await as.get('/api/photos/on-this-day?date=2026-10-12'));
    expect(hit.fallback).toBe(false);
    expect(hit.photos.map((p) => p.id)).toEqual([jpegId, SEED_PHOTO]);

    const none = await as.json<OnThisDayResponse>(await as.get('/api/photos/on-this-day?date=2026-03-03'));
    expect(none.fallback).toBe(true);
    expect(none.photos).toHaveLength(1);

    expect((await as.get('/api/photos/on-this-day?date=2026-02-30')).status).toBe(400);
  });

  it('screensaver returns every photo with display URLs', async () => {
    const body = await as.json<ScreensaverResponse>(await as.get('/api/photos/screensaver'));
    expect(body.photos).toHaveLength(3);
    for (const p of body.photos) expect(p.url.startsWith('/api/photos/file/display/')).toBe(true);
  });

  it('deleting a photo removes its row and the R2 objects no other row uses', async () => {
    expect((await as.del(`/api/photos/${jpegId}`)).status).toBe(200);
    expect(await env.PHOTOS.head(`display/${jpegId}.jpg`)).toBeNull();
    expect(await env.PHOTOS.head(`thumb/${jpegId}.jpg`)).toBeNull();
    expect((await as.get(`/api/photos/file/display/${jpegId}.jpg`)).status).toBe(404);
    const album = await as.json<AlbumResponse>(await as.get(`/api/photos/albums/${SEED_ALBUM}`));
    expect(album.photos.map((p) => p.id)).not.toContain(jpegId);
    // the cover fell back to the newest remaining upload (the WebP)
    expect(album.album.cover_url).toBe(`/api/photos/file/thumb/${webpId}.webp`);
    expect((await as.del(`/api/photos/${jpegId}`)).status).toBe(404);
  });

  it('deleting an album removes its photos and their R2 objects', async () => {
    const created = await as.json<AlbumOnlyResponse>(await as.post('/api/photos/albums', { name: 'Doomed' }));
    const display = fakeWebp(33);
    const id = await hashOf(display);
    const up = await as.fetch(`/api/photos/albums/${created.album.id}/upload`, await uploadInit(display, fakeWebp(34, 512)));
    expect(up.status).toBe(201);
    expect((await as.del(`/api/photos/albums/${created.album.id}`)).status).toBe(200);
    expect(await env.PHOTOS.head(`display/${id}.webp`)).toBeNull();
    expect(await env.PHOTOS.head(`thumb/${id}.webp`)).toBeNull();
  });
});
