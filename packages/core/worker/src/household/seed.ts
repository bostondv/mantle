// The local seed of one household: its fixture rows and images, written into its own object. ENV=local only: every other
// env refuses, so a production object cannot be seeded even by a caller that reaches its RPC. The object's `seed` RPC (do.ts)
// calls this, and the front's local route (front/local.ts) reaches that RPC. The rows arrive as statements from
// scripts/seed-sql.ts; only INSERT and DELETE on application tables are accepted, so a seed cannot touch the runtime's own
// tables (_fd_*, sqlite_*) or change the schema.
import { z } from 'zod';
import type { Env } from '../env.ts';

export interface SeedImage {
  /** The key inside the household's prefix of the shared bucket (household/photos.ts), e.g. `display/<name>.webp`. */
  key: string;
  bytes: Uint8Array;
  contentType?: string;
}

export interface SeedInput {
  /** Run in order, one statement each, in one transaction: a failure leaves the rows as they were. */
  statements: string[];
  images: SeedImage[];
}

export interface SeedResult {
  statements: number;
  images: number;
}

/** A seed that is refused. The message names the rule, never a value (the rows are personal data). */
export class SeedRefused extends Error {
  constructor(reason: string) {
    super(`seed refused: ${reason}`);
    this.name = 'SeedRefused';
  }
}

const INPUT = z
  .object({
    statements: z.array(z.string()),
    images: z.array(z.object({ key: z.string().min(1), bytes: z.instanceof(Uint8Array), contentType: z.string().optional() }).strict()),
  })
  .strict();

// the verb and the table name; the table is what the rules below look at
const WRITE = /^(INSERT INTO|DELETE FROM)\s+"?([a-z][a-z0-9_]*)"?(?=[\s(;])/i;

/**
 * True when the text holds a second statement, or an unterminated string: a `;` outside quotes that is not the last character.
 * A quote opened and closed again (the '' escape) is still inside the string, so it needs no special case.
 */
export function holdsMoreThanOneStatement(sql: string): boolean {
  const text = sql.trim().replace(/;$/, '');
  let quote: '"' | "'" | null = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === ';') {
      return true;
    }
  }
  return quote !== null;
}

/** Throws SeedRefused for the first statement that is not one INSERT or DELETE on an application table. */
export function checkSeedStatements(statements: readonly string[]): void {
  statements.forEach((statement, i) => {
    const match = WRITE.exec(statement.trimStart());
    if (!match) throw new SeedRefused(`statement ${i} is not an INSERT or a DELETE`);
    if (/^(_fd_|sqlite_)/i.test(match[2]!)) throw new SeedRefused(`statement ${i} writes a runtime table`);
    if (holdsMoreThanOneStatement(statement)) throw new SeedRefused(`statement ${i} holds more than one statement`);
  });
}

/**
 * Writes the seed into a household's object: the images through its scoped bucket, then the statements in one synchronous
 * transaction (a throw rolls every statement back). `storage` is the object's storage and `env` its scoped environment.
 */
export async function seedHousehold(storage: DurableObjectStorage, env: Env, input: unknown): Promise<SeedResult> {
  if (env.ENV !== 'local') throw new SeedRefused('not a local environment');
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) throw new SeedRefused('input does not match the seed format');
  const { statements, images } = parsed.data;
  checkSeedStatements(statements);
  for (const image of images) {
    await env.PHOTOS.put(image.key, image.bytes, image.contentType ? { httpMetadata: { contentType: image.contentType } } : undefined);
  }
  storage.transactionSync(() => {
    for (const statement of statements) storage.sql.exec(statement);
  });
  return { statements: statements.length, images: images.length };
}
