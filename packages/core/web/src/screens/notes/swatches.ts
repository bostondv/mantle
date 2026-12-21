import type { NoteColor } from '@fd/shared';

/** Soft card colours. `null` is the plain card. */
export const SWATCHES: Array<{ color: NoteColor | null; label: string; bg: string }> = [
  { color: null, label: 'Plain', bg: '#FAF8F3' },
  { color: 'sun', label: 'Sun', bg: '#FBF0D9' },
  { color: 'mint', label: 'Mint', bg: '#E1F3EA' },
  { color: 'sky', label: 'Sky', bg: '#E4EEFB' },
  { color: 'rose', label: 'Rose', bg: '#FAE5EE' },
  { color: 'lilac', label: 'Lilac', bg: '#EDE9FC' },
];

export const noteBg = (color: NoteColor | null): string => SWATCHES.find((s) => s.color === color)?.bg ?? '#FAF8F3';
