/**
 * Reads a wrangler.jsonc for the placeholders a template ships (REPLACE_ME, the all-zero ids). Shared by the hosted entry's
 * deploy guard (apps/cloud/scripts/deploy-guard.ts) and the self-hosted setup and deploy (scripts/setup.ts, scripts/deploy-self.ts).
 */

/** Values only the template ships: REPLACE_ME, and the all-zero ids (a D1 UUID, a 32-hex KV namespace id). */
export const PLACEHOLDER = /REPLACE_ME|^0{8}-0{4}-0{4}-0{4}-0{8}[0-9a-f]{4}$|^0{28}[0-9a-f]{4}$/;

/** Index just past the string literal that opens at `start` (a double quote). */
function stringEnd(text: string, start: number): number {
  let j = start + 1;
  while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
  return j + 1;
}

/** Removes // and block comments and trailing commas outside strings, so wrangler's JSONC parses with JSON.parse. */
export function stripJsonc(text: string): string {
  let noComments = '';
  for (let i = 0; i < text.length; ) {
    if (text[i] === '"') {
      const end = stringEnd(text, i);
      noComments += text.slice(i, end);
      i = end;
    } else if (text.startsWith('//', i)) {
      const eol = text.indexOf('\n', i);
      i = eol < 0 ? text.length : eol;
    } else if (text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      i = close < 0 ? text.length : close + 2;
    } else {
      noComments += text[i];
      i++;
    }
  }
  let out = '';
  for (let i = 0; i < noComments.length; ) {
    if (noComments[i] === '"') {
      const end = stringEnd(noComments, i);
      out += noComments.slice(i, end);
      i = end;
    } else {
      if (noComments[i] === ',' && /^\s*[}\]]/.test(noComments.slice(i + 1))) {
        // a trailing comma: dropped
      } else {
        out += noComments[i];
      }
      i++;
    }
  }
  return out;
}

/** Every string in the top level of a parsed wrangler config (not `env`) that is still a placeholder, as `path = "value"`. */
export function placeholdersIn(config: Record<string, unknown>): string[] {
  const found: string[] = [];
  const walk = (value: unknown, at: string): void => {
    if (typeof value === 'string') {
      if (PLACEHOLDER.test(value)) found.push(`${at} = "${value}"`);
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${at}[${i}]`));
    } else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) walk(inner, `${at}.${key}`);
    }
  };
  for (const [key, value] of Object.entries(config)) if (key !== 'env') walk(value, key);
  return found;
}

/** The placeholders left in a wrangler.jsonc (JSONC text), at the top level or in the named environment. Empty when it is ready to deploy. */
export function deployProblems(jsonc: string, env?: string): string[] {
  const config = JSON.parse(stripJsonc(jsonc)) as Record<string, unknown>;
  if (!env) return placeholdersIn(config);
  const section = (config.env as Record<string, Record<string, unknown>> | undefined)?.[env];
  if (!section) return [`env.${env} is missing`];
  return placeholdersIn(section).map((p) => `env.${env}.${p}`);
}
