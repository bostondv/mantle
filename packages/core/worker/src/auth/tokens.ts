// Every secret the sign-in flows hand out is stored as an HMAC under SESSION_KEY, with a purpose prefix, so a value minted
// for one flow never matches another. Nothing raw is stored: a leaked lobby or household row gives no code, link or secret.
import { hmacHex, randomDigits, randomToken } from '../lib/crypto.ts';

/** A pairing's secret (the new device's cookie), 64 hex characters. */
export const newPairSecret = (): string => randomToken(32);

/** The 6-digit code of a pairing, derived from its secret: a reload of the page shows the same code again. */
export async function pairCodeFor(secret: string, key: string): Promise<string> {
  const h = await hmacHex(`paircode:${secret}`, key);
  return String(parseInt(h.slice(0, 8), 16) % 1_000_000).padStart(6, '0');
}

export const pairCodeHash = (code: string, key: string) => hmacHex(`pair:${code}`, key);
export const pairSecretHash = (secret: string, key: string) => hmacHex(`pairsecret:${secret}`, key);

/** The browser cookie that binds an email code to the browser that asked for it (its value is random, 64 hex). */
export const newBrowserId = (): string => randomToken(32);
export const browserHash = (browserId: string, key: string) => hmacHex(`browser:${browserId}`, key);
/** A code is bound to its browser: the same six digits in another browser hash to something else. */
export const emailCodeHash = (code: string, browserId: string, key: string) => hmacHex(`emailcode:${browserId}:${code}`, key);

/** A one-tap email link or a member sign-in link: 32 random bytes as 64 hex characters. */
export const isToken = (t: unknown): t is string => typeof t === 'string' && /^[0-9a-f]{64}$/.test(t);
export const newToken = (): string => randomToken(32);
export const emailLinkHash = (token: string, key: string) => hmacHex(`emaillink:${token}`, key);
export const linkTokenHash = (token: string, key: string) => hmacHex(`signinlink:${token}`, key);
export const inviteTokenHash = (token: string, key: string) => hmacHex(`invite:${token}`, key);

/** The six-digit code a person types: digits only, exactly six. */
export const SIX_DIGITS = /^\d{6}$/;

/** A fresh six-digit code (uniform: randomDigits rejects the biased tail). */
export const newEmailCode = (): string => randomDigits(6);
