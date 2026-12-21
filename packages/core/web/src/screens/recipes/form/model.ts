// Form state shared by the recipe editor and the draft review, and its conversion to/from the API shapes.
import type { Draft, DraftCounts, DraftData, DraftFlag, DraftIngredient, HeadsUpInput, HeadsUpKind, IngredientInput, Recipe, RecipeInput } from '@fd/shared';

/** One ingredient line. A line starting with "#" is a group heading ("# To serve") for the lines below it. */
export interface IngRow {
  key: string;
  raw: string;
  qty: number | null;
  unit: string | null;
  item: string | null;
  note: string | null;
  grp: string | null;
  flag?: DraftFlag;
  /** the text changed since the server last read it: send `raw` alone so it is parsed again */
  dirty: boolean;
}
export interface StepRow {
  key: string;
  text: string;
}
/** One heads-up line. kind and lead_minutes are the server's reading, kept only while the text is unchanged. */
export interface HeadsUpRow {
  key: string;
  text: string;
  kind?: HeadsUpKind;
  lead_minutes?: number | null;
}
export interface FormState {
  title: string;
  emoji: string | null;
  emojiPicked: boolean;
  photoUrl: string | null;
  photoKey: string | null;
  servings: string;
  yield_text: string;
  prep: string;
  cook: string;
  tags: string[];
  ings: IngRow[];
  steps: StepRow[];
  /** null = never touched on a new recipe (the server works them out from the steps) */
  headsUp: HeadsUpRow[] | null;
  notes: string;
  source_url: string;
  source_site: string | null;
}

let seq = 0;
export const newKey = () => `r${++seq}`;
export const isHead = (r: { raw: string }) => r.raw.trimStart().startsWith('#');
export const headText = (raw: string) => raw.trim().replace(/^#+\s*/, '');

export const blankIng = (raw = ''): IngRow => ({ key: newKey(), raw, qty: null, unit: null, item: null, note: null, grp: null, dirty: true });
export const blankHeadsUp = (text = ''): HeadsUpRow => ({ key: newKey(), text });
const headsUpRows = (list: { text: string; kind: HeadsUpKind; lead_minutes: number | null }[] | undefined): HeadsUpRow[] =>
  (list ?? []).map((h) => ({ key: newKey(), text: h.text, kind: h.kind, lead_minutes: h.lead_minutes }));
export const blankStep = (text = ''): StepRow => ({ key: newKey(), text });

const num = (v: number | null | undefined) => (v == null ? '' : String(v));

/** Ingredient rows from stored lines, with a heading row wherever the group changes. */
function rowsFrom(list: { raw: string; qty: number | null; unit: string | null; item: string | null; note: string | null; grp: string | null; flag?: DraftFlag; unparsed?: boolean }[]): IngRow[] {
  const out: IngRow[] = [];
  let grp: string | null = null;
  for (const i of list) {
    if ((i.grp ?? null) !== grp) {
      grp = i.grp ?? null;
      out.push({ ...blankIng(`# ${grp ?? ''}`.trimEnd()), dirty: false });
    }
    const flag = i.flag ?? (i.unparsed ? 'unparsed' : undefined);
    out.push({ key: newKey(), raw: i.raw, qty: i.qty, unit: i.unit, item: i.item, note: i.note, grp: i.grp ?? null, flag, dirty: false });
  }
  return out;
}

export function fromDraft(d: Draft): FormState {
  const x = d.draft;
  return {
    title: x?.title ?? '', emoji: x?.emoji ?? null, emojiPicked: false, photoUrl: d.photo_url, photoKey: x?.photo_key ?? null,
    servings: num(x?.servings), yield_text: x?.yield_text ?? '', prep: num(x?.prep_minutes), cook: num(x?.cook_minutes),
    tags: x?.tags ?? [], ings: rowsFrom(x?.ingredients ?? []), steps: (x?.steps ?? []).map(blankStep), headsUp: headsUpRows(x?.heads_up), notes: '',
    source_url: x?.source_url ?? '', source_site: x?.source_site ?? null,
  };
}

export function fromRecipe(r: Recipe): FormState {
  return {
    title: r.title, emoji: r.emoji, emojiPicked: true, photoUrl: r.photo_url, photoKey: r.photo_key,
    servings: num(r.servings), yield_text: r.yield_text ?? '', prep: num(r.prep_minutes), cook: num(r.cook_minutes),
    tags: r.tags, ings: rowsFrom(r.ingredients), steps: r.steps.map((s) => blankStep(s.text)), headsUp: headsUpRows(r.heads_up), notes: r.notes ?? '',
    source_url: r.source_url ?? '', source_site: r.source_site,
  };
}

export const emptyForm = (): FormState => ({
  title: '', emoji: null, emojiPicked: false, photoUrl: null, photoKey: null, servings: '', yield_text: '', prep: '', cook: '',
  tags: [], ings: [blankIng()], steps: [blankStep()], headsUp: null, notes: '', source_url: '', source_site: null,
});

const toInt = (s: string): number | null => {
  const n = Math.round(Number(s.trim()));
  return s.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
};

/** Non-empty ingredient lines in API form, plus the rows they came from (to map a response back). */
function ingredientsOut(rows: IngRow[]): { keys: string[]; list: (IngredientInput & { flag?: DraftFlag })[] } {
  const keys: string[] = [];
  const list: (IngredientInput & { flag?: DraftFlag })[] = [];
  let grp: string | null = null;
  for (const r of rows) {
    if (isHead(r)) {
      grp = headText(r.raw) || null;
      continue;
    }
    const raw = r.raw.trim();
    if (!raw) continue;
    keys.push(r.key);
    if (r.dirty) list.push({ raw, qty: null, unit: null, item: null, note: null, grp });
    else list.push({ raw, qty: r.qty, unit: r.unit, item: r.item, note: r.note, grp, ...(r.flag ? { flag: r.flag } : {}) });
  }
  return { keys, list };
}

const steps = (f: FormState) => f.steps.map((s) => s.text.trim()).filter(Boolean);
const servingsOut = (f: FormState) => {
  const n = toInt(f.servings);
  return n && n > 0 ? n : null;
};

export function toDraftData(f: FormState): { data: DraftData; keys: string[] } {
  const { keys, list } = ingredientsOut(f.ings);
  const data: DraftData = {
    title: f.title.trim(), servings: servingsOut(f), prep_minutes: toInt(f.prep), cook_minutes: toInt(f.cook), tags: f.tags,
    ingredients: list as DraftIngredient[], steps: steps(f), source_url: f.source_url.trim() || null, source_site: f.source_site,
    emoji: f.emoji, yield_text: f.yield_text.trim() || null, photo_key: f.photoKey,
    heads_up: (f.headsUp ?? []).filter((h) => h.text.trim()).map((h) => ({ text: h.text.trim(), kind: h.kind ?? 'other', lead_minutes: h.lead_minutes ?? null })),
  };
  return { data, keys };
}

/** An unchanged line keeps the server's reading; an edited one is sent as text alone to be read again. */
const headsUpOut = (h: HeadsUpRow): HeadsUpInput => ({ text: h.text.trim(), ...(h.kind !== undefined ? { kind: h.kind, lead_minutes: h.lead_minutes ?? null } : {}) });

export function toRecipeInput(f: FormState): RecipeInput {
  const url = f.source_url.trim();
  return {
    title: f.title.trim(), source_url: url || null, source_site: url ? f.source_site : null, photo_key: f.photoKey, emoji: f.emoji,
    servings: servingsOut(f), yield_text: f.yield_text.trim() || null, prep_minutes: toInt(f.prep), cook_minutes: toInt(f.cook),
    tags: f.tags, notes: f.notes.trim() || null, ingredients: ingredientsOut(f.ings).list, steps: steps(f),
    ...(f.headsUp ? { heads_up: f.headsUp.filter((h) => h.text.trim()).map(headsUpOut) } : {}),
  };
}

/** Applies the server's reading of each line back onto the rows it was sent from, unless they changed meanwhile. */
export function mergeParsed(rows: IngRow[], sentKeys: string[], sentRaw: string[], back: DraftIngredient[]): IngRow[] {
  const byKey = new Map<string, DraftIngredient>();
  sentKeys.forEach((k, i) => back[i] && byKey.set(k, back[i]!));
  return rows.map((r) => {
    const b = byKey.get(r.key);
    const at = sentKeys.indexOf(r.key);
    if (!b || r.raw.trim() !== sentRaw[at]) return r;
    return { ...r, qty: b.qty, unit: b.unit, item: b.item, note: b.note, flag: b.flag, dirty: false };
  });
}

/** Stable text of everything the person can change, to tell whether there are unsaved edits. */
export const snapshot = (f: FormState): string =>
  JSON.stringify([f.title, f.emoji, f.photoKey, f.servings, f.yield_text, f.prep, f.cook, f.tags, f.notes, f.source_url, f.ings.map((r) => r.raw), f.steps.map((s) => s.text), (f.headsUp ?? []).map((h) => h.text)]);

export const countsOf = (rows: IngRow[]): DraftCounts => {
  const c: DraftCounts = { read: 0, guessed: 0, missing: 0, unparsed: 0 };
  for (const r of rows) {
    if (isHead(r) || !r.raw.trim()) continue;
    if (r.flag === 'guessed') c.guessed++;
    else if (r.flag === 'missing') c.missing++;
    else if (r.flag === 'unparsed' || (!r.item && !r.dirty)) c.unparsed++;
    else c.read++;
  }
  return c;
};

const FRACS: [number, string][] = [[0.125, '⅛'], [0.25, '¼'], [1 / 3, '⅓'], [0.375, '⅜'], [0.5, '½'], [0.625, '⅝'], [2 / 3, '⅔'], [0.75, '¾'], [0.875, '⅞']];
/** 1.5 -> "1½", 0.25 -> "¼", 2 -> "2" */
export function fmtQty(q: number): string {
  const whole = Math.floor(q + 0.02);
  const rest = q - whole;
  if (rest < 0.02) return String(whole);
  const f = FRACS.find(([v]) => Math.abs(v - rest) < 0.02);
  if (f) return (whole ? String(whole) : '') + f[1];
  return String(Math.round(q * 100) / 100);
}

export const ART = [
  'radial-gradient(circle at 30% 30%, #FBF0D9, #FBF0D9 60%, rgba(201, 126, 18, .26))',
  'radial-gradient(circle at 30% 30%, #FBE7E5, rgba(196, 59, 52, .22) 60%, rgba(196, 59, 52, .22))',
  'radial-gradient(circle at 30% 30%, #E1F3EA, #E1F3EA 60%, rgba(29, 138, 94, .22))',
  'radial-gradient(circle at 30% 30%, #E4EEFB, #E4EEFB 60%, rgba(47, 99, 201, .22))',
];
export const artFor = (title: string): string => {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ART[h % ART.length]!;
};
