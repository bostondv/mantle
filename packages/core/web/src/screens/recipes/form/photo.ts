// Recipe photos from the device: shrunk like the import photos, then uploaded to POST /api/recipes/photo. The answer is a
// photo_key that the recipe or the draft is saved with.
import { ApiError } from '../../../api.ts';
import { writeFetch } from '../../../net.ts';
import { shrinkPhoto } from './import.ts';

/** Shrinks a device photo and uploads it as multipart field `photo`. Resolves to the photo_key. Throws on any failure. */
export async function uploadRecipePhoto(file: File): Promise<string> {
  const body = new FormData();
  body.append('photo', await shrinkPhoto(file), 'photo.jpg');
  let res: Response;
  try {
    res = await writeFetch('/api/recipes/photo', { method: 'POST', body, credentials: 'same-origin', headers: { accept: 'application/json' } });
  } catch {
    throw new ApiError(0, 'network', 'Network error');
  }
  if (res.status === 401) {
    location.href = '/signin';
    throw new ApiError(401, 'unauthorized');
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, j.error ?? 'error');
  }
  return ((await res.json()) as { photo_key: string }).photo_key;
}

const PHOTO_SAVE: Record<string, string> = {
  photo_not_found: 'That photo was lost. Choose it again.',
  photo_in_use: 'That photo is already on another recipe. Choose another.',
};

/** The message for a save the Worker refused because of its photo, or null for any other failure. */
export function photoSaveMessage(e: unknown): string | null {
  return e instanceof ApiError ? (PHOTO_SAVE[e.code] ?? null) : null;
}
