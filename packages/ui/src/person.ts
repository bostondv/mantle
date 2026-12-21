/**
 * The per-person colour set: --c (solid), --soft (pastel fill), --tx (text that reads on --soft) and --edge (the 1 px edge
 * of an event or chip). Derived from a member's stored colour. The five household colours have their own tuned tones
 * (tokens.css .p-* classes); the colours stored before the palette changed map to the new one of the same hue, so nobody's
 * colour changes hue family. Any other '#RRGGBB' is derived from itself.
 */

interface Tones {
  c: string;
  soft: string;
  tx: string;
}

/** Morgan Cobalt, Jamie Rosehip, Nora Meadow, Felix Marigold, Family Plum (DESIGN.md). */
const PALETTE: Record<string, Tones> = {
  '#2F67D8': { c: '#2F67D8', soft: '#E4EDFB', tx: '#1B408F' },
  '#BF3970': { c: '#BF3970', soft: '#FAE5EE', tx: '#8F2350' },
  '#1C8E60': { c: '#1C8E60', soft: '#E0F4EB', tx: '#115D3E' },
  '#DC8A14': { c: '#DC8A14', soft: '#FDF0D5', tx: '#7F4C05' },
  '#6E52D9': { c: '#6E52D9', soft: '#EDE9FC', tx: '#432D9B' },
};

/** The five colours of the first palette (stored in existing households and the example household) and their new tone. */
const LEGACY: Record<string, string> = {
  '#3D74F2': '#2F67D8', // Blue -> Cobalt
  '#E2508F': '#BF3970', // Pink -> Rosehip
  '#1FA36E': '#1C8E60', // Green -> Meadow
  '#F0A01A': '#DC8A14', // Amber -> Marigold
  '#7C5CFA': '#6E52D9', // Violet -> Plum
};

function parse(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hexOf(rgb: number[]): string {
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}
function mix(rgb: [number, number, number], other: number, amount: number): string {
  return hexOf(rgb.map((v) => Math.round(v + (other - v) * amount)));
}

export interface PersonVars {
  '--c': string;
  '--soft': string;
  '--tx': string;
  '--edge': string;
}

export function personVars(color: string): PersonVars {
  const hex = color.toUpperCase();
  const key = LEGACY[hex] ?? hex;
  const rgb = parse(key);
  const tones = PALETTE[key] ?? { c: key, soft: mix(rgb, 255, 0.86), tx: mix(rgb, 0, 0.42) };
  return { '--c': tones.c, '--soft': tones.soft, '--tx': tones.tx, '--edge': `rgba(${rgb.join(', ')}, .24)` };
}

/** Use as `<div style={personStyle(member.color)}>`. */
export const personStyle = (color: string) => personVars(color) as unknown as Record<string, string>;
