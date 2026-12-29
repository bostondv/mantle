// Email sign-in: a six-digit code and a one-tap link, sent to the address. The answer to a request is the same whether or not
// the address belongs to anyone, and whether or not a mail went out (a limit or a wait is not something the sender learns):
// the sender can not tell members from strangers. The code is bound to the browser that asked for it.
import type { Context } from 'hono';
import { z } from 'zod';
import { clientIp } from '../auth/session.ts';
import { safeNext } from '../auth/next.ts';
import { browserHash, emailCodeHash, emailLinkHash, isToken, newBrowserId, newEmailCode, newToken } from '../auth/tokens.ts';
import { hourlyCap } from '../lib/ratelimit.ts';
import { mailKind, mailerFor } from '../mail/mailer.ts';
import { signInEmail } from '../mail/templates.ts';
import type { FrontEnv } from './context.ts';
import { getFlow, setFlow, SIGNIN } from './cookies.ts';

/** A code and its link work for ten minutes. */
export const EMAIL_TTL_MS = 10 * 60_000;
/** A second code for the same address waits this long. */
export const RESEND_MS = 45_000;
/** Codes an hour for one address, requests an hour from one network, and emails sent an hour overall (all scaled up in ENV=local: lib/ratelimit.ts). */
export const PER_EMAIL_HOUR = 5;
export const PER_IP_HOUR = 20;
export const PER_GLOBAL_HOUR = 200;
const HOUR = 3_600_000;
/** The browser's binding cookie lasts as long as a code could be used. */
const BROWSER_COOKIE_SECONDS = 15 * 60;

/** Email sign-in is offered when a mailer is configured (MAILER; none on self-hosted by default). */
export const emailSignInOn = (env: Parameters<typeof mailKind>[0]): boolean => mailKind(env) !== 'none';

const address = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email('expected an email address'))
  .transform((s) => s.toLowerCase());

/** The address lower-cased, or null when it is not an address. */
export function parseEmail(value: unknown): string | null {
  const parsed = address.safeParse(typeof value === 'string' ? value : '');
  return parsed.success ? parsed.data : null;
}

/**
 * The fixed code of the one shared review/test account (secret REVIEWER_LOGIN = "address:123456"), or null for every
 * other address and when unset. It stands in for the random code and is not mailed, so app reviewers need no inbox;
 * expiry, tries and limits are those of any code.
 */
export function reviewerCode(login: string | undefined, email: string): string | null {
  const [address, code, extra] = (login ?? '').split(':');
  return extra === undefined && address?.toLowerCase() === email && SIX.test(code ?? '') ? (code as string) : null;
}
const SIX = /^\d{6}$/;

export type EmailStartOutcome = 'sent' | 'invalid' | 'off' | 'rate_limited';

/**
 * Asks for a code for the address: sets this browser's binding cookie, records the code (replacing the address's and this
 * browser's older ones) and mails the code and the link. Returns 'sent' for every address that was well formed and not
 * held back by a limit; the caller answers the same either way.
 */
export async function startEmailSignIn(c: Context<FrontEnv>, value: unknown, next: string): Promise<EmailStartOutcome> {
  const f = c.var.front;
  const mailer = mailerFor(c.env, f.lobby);
  if (!mailer) return 'off';
  const email = parseEmail(value);
  if (!email) return 'invalid';
  const now = Date.now();
  if (!(await f.lobby.hit(`email-ip:${clientIp(c)}`, hourlyCap(c.env, PER_IP_HOUR), HOUR, now))) return 'rate_limited';

  const key = c.env.SESSION_KEY;
  const existing = getFlow(c, SIGNIN);
  const browserId = existing && isToken(existing) ? existing : newBrowserId();
  setFlow(c, SIGNIN, browserId, BROWSER_COOKIE_SECONDS, 'Lax');

  const fixed = reviewerCode(c.env.REVIEWER_LOGIN, email);
  const code = fixed ?? newEmailCode();
  const token = newToken();
  const started = await f.lobby.emailStart({
    email,
    browser_hash: await browserHash(browserId, key),
    code_hash: await emailCodeHash(code, browserId, key),
    link_hash: await emailLinkHash(token, key),
    next_path: safeNext(next),
    now,
    ttl_ms: EMAIL_TTL_MS,
    resend_ms: RESEND_MS,
    per_email: hourlyCap(c.env, PER_EMAIL_HOUR),
    window_ms: HOUR,
  });
  if (started.status === 'sent' && !fixed) {
    if (!(await f.lobby.hit('email-global', hourlyCap(c.env, PER_GLOBAL_HOUR), HOUR, now))) {
      console.error('[mail] global hourly cap reached');
      return 'sent';
    }
    // the link is the public origin's: the mail must not point at whatever host the request arrived on
    const link = `${c.env.PUBLIC_ORIGIN}/signin/code?t=${token}`;
    try {
      await mailer.send({ to: email, ...signInEmail({ code, link, minutes: EMAIL_TTL_MS / 60_000 }) });
    } catch (err) {
      console.error('[mail] send failed:', err instanceof Error ? err.name : 'unknown');
    }
  }
  return 'sent';
}

export type CodeCheck = { kind: 'ok'; email: string; next: string } | { kind: 'wrong' | 'expired' | 'too_many' };

/** Checks a typed code against the code this browser asked for. The code is single use, and five wrong ones end it. */
export async function checkEmailCode(c: Context<FrontEnv>, code: string): Promise<CodeCheck> {
  const browserId = getFlow(c, SIGNIN);
  if (!browserId || !isToken(browserId)) return { kind: 'expired' };
  const key = c.env.SESSION_KEY;
  const result = await c.var.front.lobby.emailVerify({
    browser_hash: await browserHash(browserId, key),
    code_hash: await emailCodeHash(code, browserId, key),
    now: Date.now(),
  });
  if (result.status === 'ok') return { kind: 'ok', email: result.email, next: result.next_path };
  return { kind: result.status === 'wrong' ? 'wrong' : result.status === 'too_many' ? 'too_many' : 'expired' };
}
