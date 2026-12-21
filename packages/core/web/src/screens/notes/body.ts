// Note bodies: plain text with a little markdown. Pure string work (no DOM, no Preact), so the Worker tests can use it.
//   - a line is text; a blank line is a gap
//   - "- " starts a bullet
//   - "[ ]" and "[x]" (or "[X]") start a checkbox; ticking one rewrites its line in the body
//   - http(s) links are linked wherever they appear

export type Line = { kind: 'blank' } | { kind: 'text'; text: string } | { kind: 'bullet'; text: string } | { kind: 'check'; text: string; checked: boolean };

export type Piece = { text: string; href?: string };

const CHECK = /^\s*\[( |x|X)\] ?(.*)$/;
const BULLET = /^\s*- (.*)$/;
const CHECK_MARK = /^(\s*)\[( |x|X)\]/;
const URL_RE = /https?:\/\/[^\s<>"']+/g;
const TRAILING = /[.,;:!?)\]]+$/;

export function parseLine(line: string): Line {
  if (line.trim() === '') return { kind: 'blank' };
  const check = CHECK.exec(line);
  if (check) return { kind: 'check', checked: check[1] !== ' ', text: check[2] ?? '' };
  const bullet = BULLET.exec(line);
  if (bullet) return { kind: 'bullet', text: bullet[1] ?? '' };
  return { kind: 'text', text: line };
}

export function parseBody(body: string): Line[] {
  return body.split('\n').map(parseLine);
}

/** The body with the checkbox on line `index` ticked or unticked. A line that is not a checkbox is returned unchanged. */
export function toggleCheck(body: string, index: number): string {
  const lines = body.split('\n');
  const line = lines[index];
  if (line === undefined || !CHECK_MARK.test(line)) return body;
  lines[index] = line.replace(CHECK_MARK, (_all, space: string, mark: string) => `${space}[${mark === ' ' ? 'x' : ' '}]`);
  return lines.join('\n');
}

/** Splits text into plain pieces and links. Trailing punctuation after a URL is not part of the link. */
export function linkify(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    const raw = m[0];
    const url = raw.replace(TRAILING, '');
    if (start > at) out.push({ text: text.slice(at, start) });
    out.push({ text: url, href: url });
    at = start + url.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
