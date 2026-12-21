/**
 * The Web Share Target stash. The OS posts a share (title, text, url, one file) to /recipes/share-target, which cannot
 * import in that request (no JSON, no Origin), so it parks the share and redirects to the app, which then calls
 * POST /api/import/shared { id } like any other import. The metadata lives in KV for ten minutes. A shared file's bytes
 * live in the photos bucket under shares/<id>: a file of up to 10 MB is too large for a KV value. Taking the stash deletes
 * both, and the nightly job sweeps any that were never taken. The stash is tied to the member who shared it.
 */
export const SHARE_TTL_SECONDS = 600;
const SHARE_PREFIX = 'shares/';

export interface StashedShare {
  title: string;
  text: string;
  url: string;
  file: { name: string; type: string; bytes: Uint8Array } | null;
}

/** The bindings a stash needs: the metadata's KV and the bytes' bucket (both household-scoped in a household object). */
export interface ShareStore {
  CACHE: KVNamespace;
  PHOTOS: R2Bucket;
}

const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const bytesKey = (id: string) => `${SHARE_PREFIX}${id}`;

export async function putShare(env: ShareStore, by: string, share: StashedShare): Promise<string> {
  const id = randomId();
  // the bytes first: a stash whose metadata exists always has its bytes, and a failure leaves only an orphan the sweep removes
  if (share.file) await env.PHOTOS.put(bytesKey(id), share.file.bytes, { httpMetadata: { contentType: share.file.type || undefined } });
  const meta = { by, title: share.title, text: share.text, url: share.url, file: share.file ? { name: share.file.name, type: share.file.type } : null };
  await env.CACHE.put(`share:${id}`, JSON.stringify(meta), { expirationTtl: SHARE_TTL_SECONDS });
  return id;
}

/** Reads and deletes a stash. Null when it is gone, expired, or belongs to another member. */
export async function takeShare(env: ShareStore, id: string, by: string): Promise<StashedShare | null> {
  const raw = await env.CACHE.get(`share:${id}`);
  if (!raw) return null;
  const meta = JSON.parse(raw) as { by: string; title: string; text: string; url: string; file: { name: string; type: string } | null };
  if (meta.by !== by) return null;
  await env.CACHE.delete(`share:${id}`);
  let file: StashedShare['file'] = null;
  if (meta.file) {
    const object = await env.PHOTOS.get(bytesKey(id));
    await env.PHOTOS.delete(bytesKey(id));
    if (object) file = { ...meta.file, bytes: new Uint8Array(await object.arrayBuffer()) };
  }
  return { title: meta.title, text: meta.text, url: meta.url, file };
}

/** The nightly sweep: shares past their ten minutes that were never taken. */
export async function sweepShares(photos: R2Bucket, now = Date.now()): Promise<number> {
  const stale: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await photos.list({ prefix: SHARE_PREFIX, cursor, limit: 1000 });
    for (const o of page.objects) if (now - o.uploaded.getTime() > SHARE_TTL_SECONDS * 1000) stale.push(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (let i = 0; i < stale.length; i += 1000) await photos.delete(stale.slice(i, i + 1000));
  return stale.length;
}
