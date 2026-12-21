// Household ids and the credentials that carry them. A session cookie (and the recipe-import Bearer token) is
// `<household id>.<tag>.<token>`: the tag is the first 16 hex of HMAC(`hh:<id>`, SESSION_KEY), so the front can route
// a request to a household's Durable Object only when the id was minted by this Worker. A credential with no dots is
// from before households were split out: it belongs to LEGACY_HOUSEHOLD_ID when that is set, and is no session otherwise.
import { hmacHex, safeEqual } from '../lib/crypto.ts';

/** Random ids are 16 characters of base32 (a-z, 2-7); the fixed ones are the self-hosted and local cloud households. */
export const HOUSEHOLD_ID = /^(?:[a-z2-7]{16}|home|demo|demo2)$/;

export async function householdTag(id: string, key: string): Promise<string> {
  return (await hmacHex(`hh:${id}`, key)).slice(0, 16);
}

/** The credential value for a token of one household: `<id>.<tag>.<token>`. */
export async function scopedCredential(id: string, token: string, key: string): Promise<string> {
  return `${id}.${await householdTag(id, key)}.${token}`;
}

export type Credential = { kind: 'scoped'; id: string; token: string } | { kind: 'legacy'; token: string };

/** Reads a credential value. Null when it is malformed, or its id does not carry this Worker's tag (never a DO for it). */
export async function parseCredential(value: string, key: string): Promise<Credential | null> {
  if (!value) return null;
  if (!value.includes('.')) return { kind: 'legacy', token: value };
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [id, tag, token] = parts as [string, string, string];
  if (!HOUSEHOLD_ID.test(id) || !token) return null;
  return safeEqual(tag, await householdTag(id, key)) ? { kind: 'scoped', id, token } : null;
}

/** Set by the front on every request it hands to a household object; the object refuses requests that do not carry its own id. */
export const HOUSEHOLD_HEADER = 'x-fd-household';
