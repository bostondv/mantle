import { hex } from '../lib/crypto.ts';

/** Display copies are 1600 px and thumbnails 400 px, resized on the device (plan section 6). */
export const DISPLAY_MAX_BYTES = 4 * 1024 * 1024;
export const THUMB_MAX_BYTES = 512 * 1024;

export type ImageExt = 'webp' | 'jpg' | 'png';

const CONTENT_TYPES: Record<ImageExt, string> = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };

/** R2 key file name: `<16 hex>.<ext>`. Anything else is not a photo key. */
export const KEY_NAME = /^([0-9a-f]{16})\.(webp|jpg|png)$/;

function startsWith(b: Uint8Array, bytes: number[], at = 0): boolean {
  return b.length >= at + bytes.length && bytes.every((x, i) => b[at + i] === x);
}

/** The type comes from the bytes (magic numbers), never from the file name or the Content-Type header. */
export function sniffImage(b: Uint8Array): ImageExt | null {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  // RIFF <size> WEBP
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  return null;
}

export function contentTypeOf(ext: ImageExt): string {
  return CONTENT_TYPES[ext];
}

/** Content type for a served key file name, or null if the name is not `<hash>.<ext>`. */
export function contentTypeForKeyName(name: string): string | null {
  const m = KEY_NAME.exec(name);
  return m ? CONTENT_TYPES[m[2] as ImageExt] : null;
}

/** Photo id and key stem: first 16 hex of the SHA-256 of the display bytes (the fixtures use the same length). */
export async function contentHash(bytes: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 16);
}
