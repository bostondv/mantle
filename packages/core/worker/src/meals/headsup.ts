import type { HeadsUpInput, HeadsUpItem, HeadsUpKind } from '@fd/shared';
import { parseNumber } from './ingredient.ts';

/**
 * Recipe "heads up": advance prep that has to start well before cooking (marinating, soaking, chilling, rising,
 * thawing, brining, resting, make-ahead). `detectHeadsUp` is a deterministic phrase scan used when the model found
 * none and for imports that never see the model; `normaliseHeadsUp` cleans what a client or the model sends.
 * Pure functions, no I/O.
 */

export const MAX_HEADS_UP = 5;
export const MAX_HEADS_UP_TEXT = 120;
/** Waits shorter than this are not worth a heads-up. */
const MIN_WAIT = 30;
/** "Overnight" counts as this long. */
export const OVERNIGHT = 720;
const DAY = 1440;

export const HEADS_UP_KINDS = ['marinate', 'soak', 'chill', 'rise', 'thaw', 'rest', 'make_ahead', 'other'] as const satisfies readonly HeadsUpKind[];

const WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const NUM = String.raw`\d+(?:\.\d+)?(?:[ -]\d+/\d+)?[¼½¾⅓⅔]?|\d+/\d+|[¼½¾⅓⅔]|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve`;
const UNIT = String.raw`hours?|hrs?|days?|minutes?|mins?`;
const DURATION = new RegExp(String.raw`\b(${NUM})(?:\s*(?:-|–|—|to|or)\s*(${NUM}))?\s*(${UNIT})\b`, 'gi');
const UP_TO = new RegExp(String.raw`\b(?:for\s+)?(?:up to|no more than|at most|maximum of)\s+(?:${NUM})(?:\s*(?:-|–|—|to)\s*(?:${NUM}))?\s*(?:${UNIT})\b`, 'gi');
const AT_LEAST = /\b(?:at least|a minimum of|minimum)\b/i;
const OVERNIGHT_RE = /\bovernight\b|\bnight before\b/i;
const DAY_BEFORE = /\b(?:the|a|one) (?:day|night) (?:before|ahead|in advance)\b|\b(?:a )?day ahead\b/i;

const number = (s: string): number | null => {
  const t = s.toLowerCase().trim();
  return WORDS[t] ?? parseNumber(t);
};
const toMinutes = (n: number, unit: string): number => {
  const u = unit.toLowerCase();
  return Math.round(n * (u.startsWith('d') ? DAY : u.startsWith('h') ? 60 : 1));
};

/** The longest explicit wait in a sentence in minutes (a range gives its upper end; "up to ..." is ignored), else null. */
function waitMinutes(sentence: string): number | null {
  const s = sentence.replace(UP_TO, ' ');
  let best: number | null = null;
  for (const m of s.matchAll(DURATION)) {
    const a = number(m[1]!);
    const b = m[2] ? number(m[2]) : null;
    if (a === null) continue;
    const mins = toMinutes(Math.max(a, b ?? 0), m[3]!);
    if (best === null || mins > best) best = mins;
  }
  return best;
}

/** "24 hours", "1 hour", "3 days", "90 minutes". */
export function formatWait(minutes: number): string {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (minutes >= 2 * DAY && minutes % DAY === 0) return plural(minutes / DAY, 'day');
  if (minutes >= 60 && minutes % 60 === 0) return plural(minutes / 60, 'hour');
  return plural(minutes, 'minute');
}

interface Rule {
  kind: HeadsUpKind;
  verb: RegExp;
  /** text of the item given the wait phrase ("for 24 hours", "overnight") */
  label: (when: string) => string;
}

// Order matters: the first rule that fires on a sentence wins, so "soak in the marinade overnight" is a marinade.
const RULES: Rule[] = [
  { kind: 'marinate', verb: /\bmarinat(?:e|ed|es|ing)\b|\bmarinade\b/i, label: (w) => `Marinate ${w}` },
  { kind: 'soak', verb: /\bbrin(?:e|ed|es|ing)\b/i, label: (w) => `Brine ${w}` },
  { kind: 'soak', verb: /\bsoak(?:ed|s|ing)?\b/i, label: (w) => `Soak ${w}` },
  { kind: 'thaw', verb: /\b(?:thaw|defrost)(?:ed|s|ing)?\b/i, label: (w) => `Thaw ${w}` },
  { kind: 'rise', verb: /\b(?:rise|rises|proof|proofs|proofing|prove)\b/i, label: (w) => `Let rise ${w}` },
  { kind: 'chill', verb: /\b(?:refrigerate|refrigerated|chill|chilled|freeze|freezer|fridge|refrigerator)\b/i, label: (w) => `Chill ${w}` },
  { kind: 'rest', verb: /\b(?:rest|resting|rests|let (?:it |them |the \w+ )?(?:sit|stand))\b/i, label: (w) => `Rest ${w}` },
];

/** Storage advice, not prep. */
const STORAGE = /\b(?:leftovers?|keeps?|store[sd]?|storing|storage|will last|lasts)\b/i;

const sentences = (text: string): string[] => text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.trim()).filter(Boolean);

function whenPhrase(sentence: string, explicit: number | null): string {
  if (explicit === null) return 'overnight';
  return `for ${AT_LEAST.test(sentence) ? 'at least ' : ''}${formatWait(explicit)}`;
}

function fromSentence(sentence: string): HeadsUpItem | null {
  const mins = waitMinutes(sentence);
  const overnight = OVERNIGHT_RE.test(sentence);
  const explicit = mins !== null && mins >= MIN_WAIT ? mins : null;
  const wait = explicit ?? (overnight ? OVERNIGHT : null);
  for (const rule of RULES) {
    if (!rule.verb.test(sentence)) continue;
    if (rule.kind === 'chill' && STORAGE.test(sentence)) return null;
    // thawing in the fridge takes a day or so even when the text gives no time
    if (wait === null && rule.kind === 'thaw' && /\b(?:fridge|refrigerator)\b/i.test(sentence)) {
      return { text: 'Thaw in the fridge ahead of time', kind: 'thaw', lead_minutes: null };
    }
    if (wait === null) continue;
    // "rest 10 minutes" is cooking, not prep; the wait must clear the minimum
    return { text: rule.label(whenPhrase(sentence, explicit)), kind: rule.kind, lead_minutes: wait };
  }
  if (DAY_BEFORE.test(sentence) && !STORAGE.test(sentence)) return { text: 'Prepare the day before', kind: 'make_ahead', lead_minutes: DAY };
  if (/\bmake[- ]ahead\b/i.test(sentence)) return { text: 'Can be made ahead', kind: 'make_ahead', lead_minutes: null };
  return null;
}

/** Keeps one item per kind (the longest wait; the first on a tie), in order of first appearance. */
function dedupe(items: HeadsUpItem[]): HeadsUpItem[] {
  const best = new Map<HeadsUpKind, HeadsUpItem>();
  for (const it of items) {
    const cur = best.get(it.kind);
    if (!cur || (it.lead_minutes ?? 0) > (cur.lead_minutes ?? 0)) best.set(it.kind, it);
  }
  const order = [...new Set(items.map((i) => i.kind))];
  return order.map((k) => best.get(k)!);
}

/** Advance prep found in the ingredient lines and method steps. Sorted longest wait first, at most MAX_HEADS_UP items. */
export function detectHeadsUp(ingredients: { raw: string; note?: string | null }[], steps: string[]): HeadsUpItem[] {
  const texts = [...steps, ...ingredients.map((i) => (i.note && !i.raw.includes(i.note) ? `${i.raw}, ${i.note}` : i.raw))];
  const found: HeadsUpItem[] = [];
  for (const t of texts) for (const s of sentences(t)) {
    const it = fromSentence(s);
    if (it) found.push(it);
  }
  return dedupe(found)
    .sort((a, b) => (b.lead_minutes ?? 0) - (a.lead_minutes ?? 0))
    .slice(0, MAX_HEADS_UP);
}

const isKind = (k: unknown): k is HeadsUpKind => (HEADS_UP_KINDS as readonly string[]).includes(k as string);

/**
 * Cleans a list of heads-ups from a client, a draft or the model: trims text, drops blanks and duplicates, caps the
 * list. An item that arrives with only `text` gets its kind and lead time worked out from the words ("other" and no
 * lead time when nothing is recognised); an item with both is kept as given.
 */
export function normaliseHeadsUp(list: HeadsUpInput[]): HeadsUpItem[] {
  const out: HeadsUpItem[] = [];
  for (const raw of list) {
    const text = raw.text.replace(/\s+/g, ' ').trim().slice(0, MAX_HEADS_UP_TEXT);
    if (!text || out.some((o) => o.text.toLowerCase() === text.toLowerCase())) continue;
    if (isKind(raw.kind) && raw.lead_minutes !== undefined) {
      out.push({ text, kind: raw.kind, lead_minutes: raw.lead_minutes === null ? null : Math.max(0, Math.round(raw.lead_minutes)) });
    } else {
      const found = fromSentence(text);
      out.push({ text, kind: isKind(raw.kind) ? raw.kind : found?.kind ?? 'other', lead_minutes: found?.lead_minutes ?? null });
    }
    if (out.length >= MAX_HEADS_UP) break;
  }
  return out;
}
