// The flow cookies of the sign-in pages: the pairing secret, the browser that asked for an email code, the invitation, and the
// Google state. Each is httpOnly; the __Host- prefix is used whenever the cookie is Secure (auth/cookie.ts).
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cookieSecure } from '../auth/cookie.ts';
import type { FrontEnv } from './context.ts';

export const PAIR = 'pair';
export const SIGNIN = 'signin';
export const INVITE = 'invite';
export const OAUTH = 'oauth';

type C = Context<FrontEnv>;
const nameOf = (c: C, base: string) => (cookieSecure(c.req.url, c.env) ? `__Host-${base}` : base);

export const getFlow = (c: C, base: string): string | undefined => getCookie(c, nameOf(c, base));

export function setFlow(c: C, base: string, value: string, maxAgeSeconds: number, sameSite: 'Strict' | 'Lax'): void {
  setCookie(c, nameOf(c, base), value, { httpOnly: true, secure: cookieSecure(c.req.url, c.env), sameSite, path: '/', maxAge: maxAgeSeconds });
}

export function clearFlow(c: C, base: string): void {
  deleteCookie(c, nameOf(c, base), { path: '/', secure: cookieSecure(c.req.url, c.env) });
}
