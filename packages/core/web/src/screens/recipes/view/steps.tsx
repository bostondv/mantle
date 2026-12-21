// Step text analysis: finds times ("20 minutes"), temperatures ("425°F") and ingredient names in a plain-text
// step, and renders them as nodes (never HTML strings). Cook mode also uses it to start timers and to work out
// which ingredients a step uses.
import { Icon } from '@fd/ui';
import type { ComponentChildren } from 'preact';
import type { Ingredient } from '@fd/shared';
import styles from './view.module.css';

export type Seg =
  | { kind: 'text'; text: string }
  | { kind: 'ing'; text: string; index: number }
  | { kind: 'time'; text: string; seconds: number }
  | { kind: 'temp'; text: string };

const FRACTIONS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const NUM = String.raw`(?:\d+\s?[½¼¾⅓⅔⅛]|[½¼¾⅓⅔⅛]|\d+(?:[.,]\d+)?)`;
const TIME = new RegExp(String.raw`(${NUM})(?:\s*(?:-|–|to)\s*(${NUM}))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b`, 'gi');
const TEMP = /\b\d{2,3}\s?°\s?[FC]\b(?:\s*\(\s*\d{2,3}\s?°\s?[FC]\s*\))?/g;

function num(s: string): number {
  const t = s.trim();
  const last = t.slice(-1);
  if (FRACTIONS[last] !== undefined) return (t.length > 1 ? parseFloat(t) : 0) + FRACTIONS[last]!;
  return parseFloat(t.replace(',', '.'));
}

/** "20 minutes" -> 1200. The lower end of a range ("20-25 minutes"). */
function seconds(a: string, unit: string): number {
  const n = num(a);
  const u = unit.toLowerCase();
  return Math.round(n * (u.startsWith('h') ? 3600 : u.startsWith('m') ? 60 : 1));
}

const STOP = new Set([
  'fresh', 'ground', 'large', 'small', 'medium', 'extra', 'virgin', 'whole', 'red', 'green', 'yellow', 'white', 'black', 'sweet',
  'boneless', 'skinless', 'dried', 'dry', 'cloves', 'clove', 'can', 'cans', 'pinch', 'taste', 'water', 'flat', 'leaf', 'plain',
  'light', 'dark', 'mixed', 'frozen', 'cooked', 'cold', 'warm', 'hot', 'optional', 'of', 'and', 'or', 'the', 'for', 'to',
]);

/** Crude singular form so "peppers"/"pepper", "tomatoes"/"tomato", "berries"/"berry" compare equal. */
function norm(w: string): string {
  const s = w.toLowerCase().replace(/[’']s$/, '');
  if (s.length > 4 && s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  if (/(oes|ches|shes|xes|sses)$/.test(s)) return s.slice(0, -2);
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}
const words = (s: string) => s.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? [];

/** phrase -> ingredient index. Full item names win; single words only when distinctive. */
export function ingredientLookup(ings: Pick<Ingredient, 'item'>[]): Map<string, number> {
  const map = new Map<string, number>();
  const put = (ws: string[], i: number, weak: boolean) => {
    if (!ws.length) return;
    const key = [...ws.slice(0, -1), norm(ws[ws.length - 1]!)].join(' ');
    if (!weak || !map.has(key)) map.set(key, i);
  };
  ings.forEach((g, i) => {
    const ws = words(g.item ?? '').filter((w) => w !== 'and');
    if (!ws.length) return;
    put(ws, i, false);
  });
  ings.forEach((g, i) => {
    const ws = words(g.item ?? '');
    for (const w of ws) if (w.length >= 4 && !STOP.has(w)) put([w], i, true);
  });
  return map;
}

function markIngredients(text: string, lookup: Map<string, number>): Seg[] {
  const out: Seg[] = [];
  const toks = [...text.matchAll(/[A-Za-z][A-Za-z'’-]*/g)];
  let cursor = 0;
  let i = 0;
  while (i < toks.length) {
    let hit: { len: number; index: number } | null = null;
    for (let len = Math.min(4, toks.length - i); len >= 1 && !hit; len--) {
      const ws = toks.slice(i, i + len).map((t) => t[0].toLowerCase());
      // only join words separated by a single space
      let joined = true;
      for (let k = i; k < i + len - 1 && joined; k++) joined = text.slice(toks[k]!.index! + toks[k]![0].length, toks[k + 1]!.index!) === ' ';
      if (!joined) continue;
      const key = [...ws.slice(0, -1), norm(ws[ws.length - 1]!)].join(' ');
      const idx = lookup.get(key);
      if (idx !== undefined) hit = { len, index: idx };
    }
    if (!hit) {
      i++;
      continue;
    }
    const first = toks[i]!;
    const last = toks[i + hit.len - 1]!;
    const start = first.index!;
    const end = last.index! + last[0].length;
    if (start > cursor) out.push({ kind: 'text', text: text.slice(cursor, start) });
    out.push({ kind: 'ing', text: text.slice(start, end), index: hit.index });
    cursor = end;
    i += hit.len;
  }
  if (cursor < text.length) out.push({ kind: 'text', text: text.slice(cursor) });
  return out;
}

/** Splits step text into text / ingredient / time / temperature segments. */
export function analyseStep(text: string, ings: Pick<Ingredient, 'item'>[]): Seg[] {
  const specials: { start: number; end: number; seg: Seg }[] = [];
  for (const m of text.matchAll(TIME)) {
    specials.push({ start: m.index!, end: m.index! + m[0].length, seg: { kind: 'time', text: m[0], seconds: seconds(m[1]!, m[3]!) } });
  }
  for (const m of text.matchAll(TEMP)) {
    const start = m.index!;
    if (!specials.some((s) => start < s.end && start + m[0].length > s.start)) specials.push({ start, end: start + m[0].length, seg: { kind: 'temp', text: m[0] } });
  }
  specials.sort((a, b) => a.start - b.start);
  const lookup = ingredientLookup(ings);
  const out: Seg[] = [];
  let cursor = 0;
  for (const s of specials) {
    if (s.start > cursor) out.push(...markIngredients(text.slice(cursor, s.start), lookup));
    out.push(s.seg);
    cursor = s.end;
  }
  if (cursor < text.length) out.push(...markIngredients(text.slice(cursor), lookup));
  return out;
}

/** Ingredient indexes a step mentions. */
export const stepIngredients = (segs: Seg[]): number[] => [...new Set(segs.flatMap((s) => (s.kind === 'ing' ? [s.index] : [])))];

/** The timers a step offers. */
export const stepTimes = (segs: Seg[]) => segs.flatMap((s) => (s.kind === 'time' && s.seconds > 0 ? [{ label: s.text, seconds: s.seconds }] : []));

/** A step as nodes. `onTime` makes the time chips buttons (cook mode); without it they are plain highlights. */
export function StepText({ segs, onTime, big }: { segs: Seg[]; onTime?: (label: string, seconds: number) => void; big?: boolean }) {
  const nodes: ComponentChildren[] = segs.map((s, i) => {
    if (s.kind === 'text') return s.text;
    if (s.kind === 'ing') return <mark key={i} class={styles.mIng}>{s.text}</mark>;
    if (s.kind === 'temp') return <mark key={i} class={styles.mTemp}>{s.text}</mark>;
    if (onTime && s.seconds > 0) {
      return (
        <button key={i} type="button" class={`${styles.mTime} ${styles.mTimeBtn}`} aria-label={`Start a ${s.text} timer`} onClick={() => onTime(s.text, s.seconds)}>
          <Icon name="timer" />
          {s.text}
        </button>
      );
    }
    return (
      <mark key={i} class={styles.mTime}>
        <Icon name="timer" />
        {s.text}
      </mark>
    );
  });
  return <span class={big ? styles.big : undefined}>{nodes}</span>;
}
