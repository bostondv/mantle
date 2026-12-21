import { fromBase64Url, toBase64Url } from '../lib/crypto.ts';

const enc = new TextEncoder();
const INFO = enc.encode('family-dashboard google refresh token v1');

/** AES-GCM key derived from SESSION_KEY with HKDF-SHA-256. Used for the Google refresh token and nothing else. */
async function tokenKey(sessionKey: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(sessionKey), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: INFO },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** `v1.<iv>.<ciphertext>`, base64url. A fresh 96-bit IV per call. */
export async function encryptToken(plain: string, sessionKey: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await tokenKey(sessionKey), enc.encode(plain)));
  return `v1.${toBase64Url(iv)}.${toBase64Url(ct)}`;
}

/** Throws when the value was not sealed with this SESSION_KEY (a rotated key or a tampered value). */
export async function decryptToken(sealed: string, sessionKey: string): Promise<string> {
  const [version, iv, ct] = sealed.split('.');
  if (version !== 'v1' || !iv || !ct) throw new Error('unrecognised sealed token');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(iv) }, await tokenKey(sessionKey), fromBase64Url(ct));
  return new TextDecoder().decode(plain);
}
