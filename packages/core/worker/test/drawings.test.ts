import { describe, expect, it } from 'vitest';
import type { DrawingsResponse, OkResponse, UploadDrawingResponse } from '@fd/shared';
import { DISPLAY_MAX_BYTES } from '../src/photos/image.ts';
import { anonRequest, env, signedInRequest } from './helpers.ts';

/** PNG signature plus filler: the Worker checks magic bytes only, nothing decodes the image. */
function fakePng(seed: number, size = 2048): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 13 + seed) & 0xff;
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return b;
}

/** A JPEG signature: must be refused as a drawing. */
function fakeJpeg(size = 2048): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return b;
}

/** Multipart body for POST /api/drawings, with the boundary from the same Response (see photos.test.ts). */
async function uploadInit(fields: Record<string, Blob | string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v instanceof Blob ? new File([v], `${k}.png`) : v);
  const multipart = new Response(form);
  return { method: 'POST', body: await multipart.arrayBuffer(), headers: { 'content-type': multipart.headers.get('content-type')! } };
}

const ok = (over: Record<string, Blob | string> = {}) =>
  uploadInit({ image: new Blob([fakePng(1).slice()]), thumb: new Blob([fakePng(2, 512).slice()]), width: '800', height: '600', ...over });

describe('drawings', () => {
  it('uploads a PNG and its thumbnail, stored in R2 under drawings/', async () => {
    const as = await signedInRequest();
    const res = await as.fetch('/api/drawings', await ok());
    expect(res.status).toBe(201);
    const { drawing } = await as.json<UploadDrawingResponse>(res);
    expect(drawing).toMatchObject({ width: 800, height: 600, created_by: 'morgan', image_url: `/api/drawings/${drawing.id}/image`, thumb_url: `/api/drawings/${drawing.id}/thumb` });

    expect(await env.PHOTOS.get(`drawings/${drawing.id}.png`)).not.toBeNull();
    expect(await env.PHOTOS.get(`drawings/${drawing.id}-thumb.png`)).not.toBeNull();

    const list = await as.json<DrawingsResponse>(await as.get('/api/drawings'));
    expect(list.drawings.map((d) => d.id)).toContain(drawing.id);
  });

  it('refuses bytes that are not a PNG (400), a missing file, and missing sizes', async () => {
    const as = await signedInRequest();
    const jpeg = await as.fetch('/api/drawings', await uploadInit({ image: new Blob([fakeJpeg()]), thumb: new Blob([fakePng(3, 512)]), width: '10', height: '10' }));
    expect(jpeg.status).toBe(400);
    expect((await as.json<{ error: string }>(jpeg)).error).toBe('unsupported_type');

    const badThumb = await as.fetch('/api/drawings', await uploadInit({ image: new Blob([fakePng(4)]), thumb: new Blob([fakeJpeg(512)]), width: '10', height: '10' }));
    expect(badThumb.status).toBe(400);

    const missing = await as.fetch('/api/drawings', await uploadInit({ image: new Blob([fakePng(5)]), width: '10', height: '10' }));
    expect(missing.status).toBe(400);
    expect((await as.json<{ error: string }>(missing)).error).toBe('missing_files');

    expect((await as.fetch('/api/drawings', await ok({ width: 'wide' }))).status).toBe(400);
    expect((await as.fetch('/api/drawings', await ok({ height: '0' }))).status).toBe(400);
  });

  it('refuses an image over 4 MB (413)', async () => {
    const as = await signedInRequest();
    const big = new Uint8Array(DISPLAY_MAX_BYTES + 1);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const res = await as.fetch('/api/drawings', await ok({ image: new Blob([big]) }));
    expect(res.status).toBe(413);
    expect((await as.json<{ error: string }>(res)).error).toBe('too_large');
  });

  it('serves the image and the thumbnail as private, immutable PNGs, and 304s a repeat', async () => {
    const as = await signedInRequest();
    const { drawing } = await as.json<UploadDrawingResponse>(await as.fetch('/api/drawings', await ok()));

    const img = await as.get(`/api/drawings/${drawing.id}/image`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(img.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(img.headers.get('x-content-type-options')).toBe('nosniff');
    expect(img.headers.get('content-length')).toBe(String(fakePng(1).length));
    const etag = img.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(new Uint8Array(await img.arrayBuffer())[0]).toBe(0x89);

    const again = await as.get(`/api/drawings/${drawing.id}/image`, { headers: { 'if-none-match': etag! } });
    expect(again.status).toBe(304);

    const thumb = await as.get(`/api/drawings/${drawing.id}/thumb`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('content-type')).toBe('image/png');
    expect(thumb.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    await thumb.arrayBuffer();

    expect((await as.get('/api/drawings/nope/image')).status).toBe(404);
  });

  it('delete removes the row and both R2 objects', async () => {
    const as = await signedInRequest();
    const { drawing } = await as.json<UploadDrawingResponse>(await as.fetch('/api/drawings', await ok()));
    const res = await as.del(`/api/drawings/${drawing.id}`);
    expect(await as.json<OkResponse>(res)).toEqual({ ok: true });

    expect(await env.PHOTOS.get(`drawings/${drawing.id}.png`)).toBeNull();
    expect(await env.PHOTOS.get(`drawings/${drawing.id}-thumb.png`)).toBeNull();
    expect((await as.get(`/api/drawings/${drawing.id}/image`)).status).toBe(404);
    expect((await as.del(`/api/drawings/${drawing.id}`)).status).toBe(404);
  });

  it('is behind the gate', async () => {
    expect((await anonRequest('/api/drawings')).status).toBe(401);
    expect((await anonRequest('/api/drawings/x/image')).status).toBe(401);
  });
});
