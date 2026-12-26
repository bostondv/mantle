/** @jsxImportSource hono/jsx */
// The sign-in pages and their endpoints, before any household is known: the pages (/signin, /signup, /signin/code, /signin/link,
// /signin/device, /pair, /join), the sign-in methods (Google, the email code, pairing, member links and invitations) and
// their JSON endpoints under /api/auth. A household's own auth routes (me, signout, dev sign-in, approving a pairing) are in
// routes/auth.ts, inside the household object.
import { zValidator } from '@hono/zod-validator';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { renderSVG } from 'uqr';
import { z } from 'zod';
import type { PairPollResponse, PairStartResponse } from '@fd/shared';
import {
  appleAuthorizeUrl,
  appleExpectedAudiences,
  appleNativeConfigured,
  appleWebConfigured,
  exchangeAppleCode,
  verifyAppleIdToken,
} from '../auth/apple.ts';
import { AUTH_CSS, AUTH_JS } from '../auth/assets.ts';
import { cookieSecure, sessionCookieName } from '../auth/cookie.ts';
import { safeNext, signinPath, withNext } from '../auth/next.ts';
import { PAIR_TTL, startPairing, type PairStart } from '../auth/pairing.ts';
import { clientIp, setSessionCookie } from '../auth/session.ts';
import { browserHash, emailLinkHash, inviteTokenHash, isToken, linkTokenHash, pairSecretHash, SIX_DIGITS } from '../auth/tokens.ts';
import { parseCredential, scopedCredential } from '../household/id.ts';
import { pkceChallenge, randomToken, safeEqual, signValue, verifySigned } from '../lib/crypto.ts';
import { burstLimit } from '../lib/ratelimit.ts';
import { identityFor } from '../providers/identity.ts';
import { oauthConfigured } from '../google/oauth.ts';
import { completeSignIn, signInAs, type SignInResult } from './complete.ts';
import { clearFlow, getFlow, INVITE, OAUTH, PAIR, SIGNIN, setFlow } from './cookies.ts';
import { householdOf, type FrontEnv } from './context.ts';
import { checkEmailCode, EMAIL_TTL_MS, emailSignInOn, RESEND_MS, startEmailSignIn } from './email.ts';
import { CodePage, JoinPage, LinkConfirmPage, LinkPage, MessagePage, PairPage, SignInPage } from './views.tsx';

const NOT_FOUND = { error: 'not_found' } as const;
/** The answer to a code request: the same whether a code went out, a limit held it back, or the address is unknown. */
const EMAIL_SENT = { ok: true, expires_in: EMAIL_TTL_MS / 1000, resend_in: RESEND_MS / 1000 } as const;
const FORM_LIMIT = 4096;
const APPLE_CALLBACK_LIMIT = 16 * 1024;
const APPLE_CALLBACK_PATH = '/api/auth/apple/callback';
const APPLE_NATIVE_PATH = '/api/auth/apple/native';
const APPLE_OAUTH_COOKIE = 'apple_oauth';
const MOBILE_COMPLETE_PATH = '/auth/mobile/complete';

/** Destination after sign-in: `?mobile=1` always routes through the one-time mobile code handoff. */
const nextFor = (c: Context<FrontEnv>): string => (c.req.query('mobile') === '1' ? MOBILE_COMPLETE_PATH : safeNext(c.req.query('next')));

/** Trusted Capacitor WebView origins allowed on /api/auth/apple/native (http://localhost only when ENV=local). */
function isTrustedNativeOrigin(origin: string, env: string): boolean {
  if (origin === 'capacitor://localhost' || origin === 'https://localhost') return true;
  if (env === 'local' && (origin === 'http://localhost' || origin.startsWith('http://localhost:'))) return true;
  return false;
}

/**
 * Apple's response_mode=form_post submits cross-site from https://appleid.apple.com, so browsers only send the state
 * cookie back when it carries SameSite=None; Secure. Over plain http://localhost (ENV=local), Secure cookies are
 * rejected, so local dev falls back to Lax.
 */
const appleCookieName = (c: Context<FrontEnv>) => (cookieSecure(c.req.url, c.env) ? `__Host-${APPLE_OAUTH_COOKIE}` : APPLE_OAUTH_COOKIE);
function setAppleFlowCookie(c: Context<FrontEnv>, value: string): void {
  const secure = cookieSecure(c.req.url, c.env);
  setCookie(c, appleCookieName(c), value, { httpOnly: true, secure, sameSite: secure ? 'None' : 'Lax', path: '/', maxAge: 600 });
}
function readAndClearAppleFlowCookie(c: Context<FrontEnv>): string | undefined {
  const name = appleCookieName(c);
  const value = getCookie(c, name);
  deleteCookie(c, name, { path: '/', secure: cookieSecure(c.req.url, c.env) });
  return value;
}

/** The request rule of the JSON endpoints, as the household's apiGuard states it: same origin, and a JSON body. */
const jsonRequest: MiddlewareHandler<FrontEnv> = async (c, next) => {
  const path = new URL(c.req.url).pathname;
  // Apple posts form-encoded data cross-site to /api/auth/apple/callback; it is verified via signed state cookie + RS256 ID token.
  if (path === APPLE_CALLBACK_PATH) return next();
  if (path === APPLE_NATIVE_PATH) {
    const origin = c.req.header('origin');
    const reqOrigin = new URL(c.req.url).origin;
    if (origin && isTrustedNativeOrigin(origin, c.env.ENV)) {
      if (!c.res.headers.get('access-control-allow-origin')) {
        c.header('access-control-allow-origin', origin);
        c.header('vary', 'Origin');
      }
      if (c.req.method === 'OPTIONS') {
        c.header('access-control-allow-methods', 'POST, OPTIONS');
        c.header('access-control-allow-headers', 'Authorization, Content-Type');
        c.header('access-control-max-age', '86400');
        return c.body(null, 204);
      }
    }
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      // Native iOS clients may omit Origin, or Capacitor WebView sends capacitor://localhost / https://localhost.
      if (origin && origin !== reqOrigin && !isTrustedNativeOrigin(origin, c.env.ENV)) return c.json({ error: 'bad_origin' }, 403);
      if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) return c.json({ error: 'bad_content_type' }, 415);
    }
    return next();
  }
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: 'bad_origin' }, 403);
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) return c.json({ error: 'bad_content_type' }, 415);
  }
  await next();
};

/** A form post (the sign-in pages post natively, no JS): same origin and small, read as its text fields. */
async function formOf(c: Context<FrontEnv>): Promise<Record<string, string> | null> {
  if (c.req.header('origin') !== new URL(c.req.url).origin) return null;
  if (Number(c.req.header('content-length') ?? 0) > FORM_LIMIT) return null;
  let body: Record<string, unknown>;
  try {
    body = await c.req.parseBody();
  } catch {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(body)) if (typeof value === 'string') out[name] = value;
  return out;
}

/** The session this browser holds, on the household its cookie names. Null when signed out. */
async function signedInSession(c: Context<FrontEnv>) {
  const value = getCookie(c, sessionCookieName(c.req.url, c.env));
  if (!value) return null;
  const credential = await parseCredential(value, c.env.SESSION_KEY);
  const household = await householdOf(value, c.env);
  if (!credential || !household) return null;
  return c.var.front.household(household).session(credential.token);
}

/** Approximate place for the approver's screen, from the request's Cloudflare location. */
const approxLocation = (c: Context<FrontEnv>): string => {
  const cf = (c.req.raw as Request & { cf?: { city?: string; country?: string } }).cf;
  const parts = [cf?.city, cf?.country].filter((x): x is string => !!x);
  return parts.length ? parts.join(', ') : 'Unknown';
};

/** A pairing for this browser: a new one, or the live one it already has from the same page (the same code on a reload). */
function startFor(c: Context<FrontEnv>, from: PairStart, next: string | null) {
  const existing = getFlow(c, PAIR);
  return startPairing(c.var.front.lobby, c.env.SESSION_KEY, {
    from,
    next,
    userAgent: c.req.header('user-agent') ?? null,
    ipHint: approxLocation(c),
    existingSecret: isToken(existing) ? existing : null,
    now: Date.now(),
  });
}

/** The pairing page (/pair, /signin/device): a code and a QR for the new device; auth.js polls until it is approved. */
async function pairPage(c: Context<FrontEnv>, from: PairStart, next: string): Promise<Response> {
  c.header('cache-control', 'no-store');
  const allowed = await burstLimit(c.env, c.var.front.lobby, 'pair', clientIp(c));
  const started = allowed ? await startFor(c, from, next) : null;
  if (!started || !started.ok) return c.html(<PairPage from={from} next={next} pairing={null} />, 429);
  setFlow(c, PAIR, started.pairing.secret, PAIR_TTL / 1000, 'Strict');
  const { code, expires_at } = started.pairing;
  const qr = renderSVG(`${new URL(c.req.url).origin}/pair/approve?code=${code}`, { border: 1, ecc: 'M' });
  return c.html(<PairPage from={from} next={next} pairing={{ code, expires_at, qr_svg: qr }} />);
}

/** This browser's live pending email code, or null. The browser cookie is what asked, so the page needs no address in the URL. */
async function pendingCode(c: Context<FrontEnv>) {
  const browser = getFlow(c, SIGNIN);
  if (!isToken(browser)) return null;
  return c.var.front.lobby.emailPending(await browserHash(browser, c.env.SESSION_KEY), Date.now());
}

/** The code page: the address it went to, and when a new code may be asked for. */
async function codePage(c: Context<FrontEnv>, error?: string, status: 200 | 400 | 429 = 200): Promise<Response> {
  c.header('cache-control', 'no-store');
  const pending = await pendingCode(c);
  if (!pending) return c.redirect(signinPath('/', 'expired'), 303);
  const resendWait = Math.max(0, Math.ceil((pending.created_at + RESEND_MS - Date.now()) / 1000));
  return c.html(<CodePage email={pending.email} resendWait={resendWait} next={pending.next_path} error={error} />, status);
}

/** A sign-in outcome as the page sees it: a redirect, or the refusal's sign-in page, or the host's own answer. */
function formOutcome(c: Context<FrontEnv>, out: SignInResult, next: string, status: 302 | 303 = 303): Response {
  if (out.kind === 'signed_in') return c.redirect(out.next, status);
  if (out.kind === 'refused') return c.redirect(signinPath(next, out.error), status);
  return out.response;
}

/** The same outcome as the JSON API sees it. */
function jsonOutcome(c: Context<FrontEnv>, out: SignInResult): Response {
  if (out.kind === 'signed_in') return c.json({ ok: true, next: out.next });
  if (out.kind === 'refused') return c.json({ error: out.error }, 403);
  return out.response;
}

const emailStartBody = z.object({ email: z.string().max(254), next: z.string().max(2048).optional() });
const emailVerifyBody = z.object({ code: z.string().max(12) });
const pairStartBody = z.object({ from: z.enum(['pair', 'signin']).default('pair') });
const devSignInBody = z.object({ member_id: z.string().min(1).max(40), next: z.string().max(2048).optional() });
const appleNativeBody = z.object({
  identity_token: z.string().min(1).max(8192),
  nonce: z.string().min(1).max(512).optional(),
  device_name: z.string().min(1).max(120).optional(),
});

/**
 * The household the local "Sign in as" buttons sign into: the front's devHousehold, and only where the identity provider allows
 * dev sign-in (the mock, ENV=local). Null everywhere else: production and staging have no dev sign-in.
 */
function devHouseholdOf(c: Context<FrontEnv>): string | null {
  return identityFor(c.env).allowsDevSignIn() ? c.var.front.devHousehold : null;
}

export function authFrontRoutes(): Hono<FrontEnv> {
  const app = new Hono<FrontEnv>();
  app.use('/api/auth/*', jsonRequest);
  // the same size rule as the household's JSON routes (middleware.ts apiGuard): a JSON body of more than 1 MB is refused, unread
  app.use('/api/auth/*', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }));

  app.get('/auth.css', (c) => c.body(AUTH_CSS, 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600' }));
  app.get('/auth.js', (c) => c.body(AUTH_JS, 200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' }));

  // ---- pages -----------------------------------------------------------------------------------------

  /** /signin, and /signup where a stranger may start a household. The methods are the same: the verified address decides. */
  const signInPage = async (c: Context<FrontEnv>, mode: 'signin' | 'signup'): Promise<Response> => {
    c.header('cache-control', 'no-store');
    const next = nextFor(c);
    if (await signedInSession(c)) return c.redirect(next, 302);
    const f = c.var.front;
    const identity = identityFor(c.env);
    const notSetUp = f.fixed !== null && !(await f.household(f.fixed).status()).setUp;
    const devId = devHouseholdOf(c);
    const devMembers = devId !== null && (await f.household(devId).status()).setUp ? await f.household(devId).signInMembers() : null;
    return c.html(
      <SignInPage
        devMembers={devMembers}
        google={identity.id === 'google' && oauthConfigured(c.env)}
        apple={appleWebConfigured(c.env)}
        email={emailSignInOn(c.env)}
        signUpOpen={f.options.signUpOpen === true}
        privateSite={f.fixed !== null}
        error={c.req.query('error')}
        notSetUp={notSetUp}
        next={next}
        mode={mode}
      />,
    );
  };
  app.get('/signin', (c) => signInPage(c, 'signin'));
  app.get('/signup', (c) => {
    const { signUpOpen, signUpClosed } = c.var.front.options;
    if (signUpOpen === true) return signInPage(c, 'signup');
    return signUpClosed ? signUpClosed(c) : c.redirect(withNext('/signin', c.req.query('next')), 302);
  });

  /** Another phone or laptop: the same code and QR as /pair. A browser that is already signed in has no use for it. */
  app.get('/signin/device', async (c) => {
    const next = safeNext(c.req.query('next'));
    if (await signedInSession(c)) return c.redirect(next, 302);
    return pairPage(c, 'signin', next);
  });

  /** The unpaired frame's screen. A signed-in phone that opens it goes to the approve screen. */
  app.get('/pair', async (c) => {
    if (await signedInSession(c)) return c.redirect(`/pair/approve${new URL(c.req.url).search}`, 302);
    return pairPage(c, 'pair', '/');
  });

  /** An invitation: who invited the person, to which family, and the ways in. The invitation waits in this browser. */
  app.get('/join', async (c) => {
    c.header('cache-control', 'no-store');
    const f = c.var.front;
    const token = c.req.query('t') ?? '';
    const invite = isToken(token) ? await f.lobby.inviteFind(await inviteTokenHash(token, c.env.SESSION_KEY), Date.now()) : null;
    if (!invite) {
      return c.html(
        <MessagePage title="This invitation has ended" body="It was already used, was revoked, or has expired. Ask the family member who invited you for a new one." />,
        404,
      );
    }
    // SameSite=Lax, so the cookie comes back on Google's redirect to the callback
    setFlow(c, INVITE, token, Math.max(60, Math.floor((invite.expires_at - Date.now()) / 1000)), 'Lax');
    const identity = identityFor(c.env);
    return c.html(
      <JoinPage
        familyName={invite.family_name}
        inviterName={invite.inviter_name}
        newName={invite.new_member ? invite.name : null}
        google={identity.id === 'google' && oauthConfigured(c.env)}
        apple={appleWebConfigured(c.env)}
        email={emailSignInOn(c.env)}
      />,
    );
  });

  /** The member link (scripts/signin-link.ts): GET only shows the button; the POST consumes the link. */
  app.get('/signin/link', async (c) => {
    c.header('cache-control', 'no-store');
    const f = c.var.front;
    const next = safeNext(c.req.query('next'));
    const token = c.req.query('t') ?? '';
    const placed = isToken(token) ? await f.lobby.linkPeek(await linkTokenHash(token, c.env.SESSION_KEY), Date.now()) : null;
    const member = placed ? await f.household(placed.household_id).signInMember(placed.member_id) : null;
    return c.html(<LinkPage token={member ? token : ''} member={member} next={next} />, member ? 200 : 400);
  });

  app.post('/signin/link', async (c) => {
    c.header('cache-control', 'no-store');
    const form = await formOf(c);
    if (!form) return c.text('Bad request', 400);
    const f = c.var.front;
    const next = safeNext(form.next);
    if (!isToken(form.t)) return c.html(<LinkPage token="" member={null} />, 400);
    if (!(await burstLimit(c.env, f.lobby, 'login', clientIp(c)))) {
      return c.html(<LinkPage token="" member={null} error="rate_limited" />, 429);
    }
    const hash = await linkTokenHash(form.t, c.env.SESSION_KEY);
    const now = Date.now();
    // the member is checked before the link is spent: a link for a kid or a stranger is not used up
    const peeked = await f.lobby.linkPeek(hash, now);
    const target = peeked ? await f.household(peeked.household_id).signInMember(peeked.member_id) : null;
    if (!peeked || !target) return c.html(<LinkPage token="" member={null} />, 400);
    const placed = await f.lobby.linkConsume(hash, now);
    if (!placed) return c.html(<LinkPage token="" member={null} />, 400);
    return formOutcome(c, await signInAs(c, placed.household_id, placed.member_id, next), next);
  });

  // ---- email code ------------------------------------------------------------------------------------

  /** The form on /signin: a code goes to the address, and the browser is sent to the code page. */
  app.post('/signin/email', async (c) => {
    c.header('cache-control', 'no-store');
    if (!emailSignInOn(c.env)) return c.json(NOT_FOUND, 404);
    const form = await formOf(c);
    if (!form) return c.text('Bad request', 400);
    const next = safeNext(form.next);
    const outcome = await startEmailSignIn(c, form.email ?? '', next);
    const page = form.from === 'signup' && c.var.front.options.signUpOpen === true ? '/signup' : '/signin';
    if (outcome === 'invalid') return c.redirect(signinPath(next, 'email', page), 303);
    if (outcome === 'rate_limited') return c.redirect(signinPath(next, 'rate_limited', page), 303);
    return c.redirect('/signin/code', 303);
  });

  /** The code page, or the one-tap link's confirm (GET only shows it: link scanners do not use the link). */
  app.get('/signin/code', async (c) => {
    c.header('cache-control', 'no-store');
    const link = c.req.query('t');
    if (link === undefined) return codePage(c);
    const row = isToken(link) ? await c.var.front.lobby.emailLinkPeek(await emailLinkHash(link, c.env.SESSION_KEY), Date.now()) : null;
    if (!row) {
      return c.html(<MessagePage title="This link can't be used" body="It has expired or was already used. Ask for a new code and try again." />, 400);
    }
    return c.html(<LinkConfirmPage token={link} email={row.email} next={row.next_path} />);
  });

  /** Enters a six-digit code (this browser's), or consumes a one-tap link (from any browser). */
  app.post('/signin/code', async (c) => {
    c.header('cache-control', 'no-store');
    const form = await formOf(c);
    if (!form) return c.text('Bad request', 400);
    const f = c.var.front;
    if (!(await burstLimit(c.env, f.lobby, 'login', clientIp(c)))) return codePage(c, 'rate_limited', 429);
    if (form.t !== undefined) {
      const used = isToken(form.t) ? await f.lobby.emailLinkConsume(await emailLinkHash(form.t, c.env.SESSION_KEY), Date.now()) : null;
      if (!used) {
        return c.html(<MessagePage title="This link can't be used" body="It has expired or was already used. Ask for a new code and try again." />, 400);
      }
      clearFlow(c, SIGNIN);
      const next = safeNext(used.next_path);
      return formOutcome(c, await completeSignIn(c, used.email, next), next);
    }
    const code = form.code ?? '';
    if (!SIX_DIGITS.test(code)) return codePage(c, 'wrong_code', 400);
    const result = await checkEmailCode(c, code);
    if (result.kind === 'ok') {
      clearFlow(c, SIGNIN);
      return formOutcome(c, await completeSignIn(c, result.email, result.next), result.next);
    }
    if (result.kind === 'expired') return c.redirect(signinPath('/', 'expired'), 303);
    if (result.kind === 'too_many') return codePage(c, 'too_many', 429);
    return codePage(c, 'wrong_code', 400);
  });

  // ---- Google ----------------------------------------------------------------------------------------

  app.get('/api/auth/google/start', async (c) => {
    const identity = identityFor(c.env);
    if (identity.id !== 'google' || !oauthConfigured(c.env)) return c.json(NOT_FOUND, 404);
    const state = randomToken(16);
    const nonce = randomToken(16);
    const verifier = randomToken(32);
    const next = nextFor(c);
    const redirectUri = `${new URL(c.req.url).origin}/api/auth/google/callback`;
    const url = identity.authorizeUrl({ state, nonce, codeChallenge: await pkceChallenge(verifier), redirectUri });
    if (!url) return c.json(NOT_FOUND, 404);
    // state, nonce, verifier and next travel in a signed cookie (the next is encoded: its value uses ':' as a separator)
    setFlow(c, OAUTH, await signValue(`${state}:${nonce}:${verifier}:${encodeURIComponent(next)}`, c.env.SESSION_KEY), 600, 'Lax');
    return c.redirect(url, 302);
  });

  app.get('/api/auth/google/callback', async (c) => {
    const identity = identityFor(c.env);
    if (identity.id !== 'google' || !oauthConfigured(c.env)) return c.json(NOT_FOUND, 404);
    const stored = getFlow(c, OAUTH);
    clearFlow(c, OAUTH);
    const plain = stored ? await verifySigned(stored, c.env.SESSION_KEY) : null;
    const [state, nonce, verifier, nextPart = ''] = plain?.split(':') ?? [];
    let next = '/';
    try {
      next = safeNext(decodeURIComponent(nextPart));
    } catch {
      next = '/';
    }
    const fail = (reason: string) => c.redirect(signinPath(next, reason), 302);
    const q = c.req.query();
    if (!state || !nonce || !verifier || q.state !== state || !q.code) return fail('google');
    if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) return fail('rate_limited');
    let email: string;
    try {
      ({ email } = await identity.exchangeCode({ code: q.code, codeVerifier: verifier, redirectUri: `${new URL(c.req.url).origin}/api/auth/google/callback`, nonce }));
    } catch {
      return fail('google');
    }
    return formOutcome(c, await completeSignIn(c, email, next), next, 302);
  });

  // ---- Apple -----------------------------------------------------------------------------------------

  app.get('/api/auth/apple/start', async (c) => {
    if (!appleWebConfigured(c.env)) return c.json(NOT_FOUND, 404);
    const next = nextFor(c);
    if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) {
      return c.redirect(signinPath(next, 'rate_limited'), 302);
    }
    const state = randomToken(16);
    const nonce = randomToken(16);
    const mobile = c.req.query('mobile') === '1';
    const redirectUri = `${new URL(c.req.url).origin}${APPLE_CALLBACK_PATH}`;
    const url = appleAuthorizeUrl({ clientId: c.env.APPLE_CLIENT_ID!, redirectUri, state, nonce });
    // state, nonce, mobile flag and next travel in a signed SameSite=None; Secure cookie so Apple's cross-site form_post includes it.
    setAppleFlowCookie(c, await signValue(`${state}:${nonce}:${mobile ? '1' : '0'}:${encodeURIComponent(next)}`, c.env.SESSION_KEY));
    return c.redirect(url, 302);
  });

  // Apple posts form-encoded data cross-site (response_mode=form_post). Note that the separate INVITE cookie is SameSite=Lax,
  // so invite acceptance flows rely on email/Google or a follow-up sign-in; here we verify state via the SameSite=None cookie.
  app.post(APPLE_CALLBACK_PATH, async (c) => {
    if (!appleWebConfigured(c.env)) return c.json(NOT_FOUND, 404);
    const stored = readAndClearAppleFlowCookie(c);
    const plain = stored ? await verifySigned(stored, c.env.SESSION_KEY) : null;
    const [state, nonce, mobileFlag, nextPart = ''] = plain?.split(':') ?? [];
    let next = mobileFlag === '1' ? '/auth/mobile/complete' : '/';
    try {
      next = safeNext(decodeURIComponent(nextPart));
    } catch {
      next = mobileFlag === '1' ? '/auth/mobile/complete' : '/';
    }
    const fail = (reason: string) => c.redirect(signinPath(next, reason), 302);
    if (Number(c.req.header('content-length') ?? 0) > APPLE_CALLBACK_LIMIT) return fail('apple');
    let rawBody: Record<string, unknown>;
    try {
      rawBody = await c.req.parseBody();
    } catch {
      return fail('apple');
    }
    const postedState = typeof rawBody.state === 'string' ? rawBody.state : '';
    const postedCode = typeof rawBody.code === 'string' ? rawBody.code : '';
    const postedIdToken = typeof rawBody.id_token === 'string' ? rawBody.id_token : '';
    if (!state || !nonce || !postedState || !safeEqual(postedState, state)) return fail('apple');
    if (typeof rawBody.error === 'string' && rawBody.error) return fail('apple');
    if (!postedCode && !postedIdToken) return fail('apple');
    if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) return fail('rate_limited');
    let idToken = postedIdToken;
    if (postedCode) {
      try {
        const exchanged = await exchangeAppleCode(c.env, {
          code: postedCode,
          redirectUri: `${new URL(c.req.url).origin}${APPLE_CALLBACK_PATH}`,
        });
        if (exchanged.id_token) idToken = exchanged.id_token;
      } catch {
        return fail('apple');
      }
    }
    if (!idToken) return fail('apple');
    let email: string;
    try {
      ({ email } = await verifyAppleIdToken(idToken, {
        expectedAudiences: [c.env.APPLE_CLIENT_ID!],
        expectedNonce: nonce,
      }));
    } catch {
      return fail('apple');
    }
    return formOutcome(c, await completeSignIn(c, email, next), next, 302);
  });

  // Native iOS Sign in with Apple (ASAuthorizationAppleIDProvider). Returns a scoped Bearer phone session credential.
  app.post(APPLE_NATIVE_PATH, zValidator('json', appleNativeBody), async (c) => {
    c.header('cache-control', 'no-store');
    const isLocal = c.env.ENV === 'local';
    if (!appleNativeConfigured(c.env) && !isLocal) return c.json(NOT_FOUND, 404);
    if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) return c.json({ error: 'rate_limited' }, 429);
    const body = c.req.valid('json');
    let email: string;
    if (isLocal && body.identity_token.startsWith('mock:')) {
      // ENV=local dev helper only; fails closed in production and staging.
      email = body.identity_token.slice(5).trim().toLowerCase();
      if (!email) return c.json({ error: 'invalid_token' }, 401);
    } else {
      if (!appleNativeConfigured(c.env)) return c.json(NOT_FOUND, 404);
      try {
        ({ email } = await verifyAppleIdToken(body.identity_token, {
          expectedAudiences: appleExpectedAudiences(c.env),
          expectedNonce: body.nonce,
        }));
      } catch {
        return c.json({ error: 'invalid_token' }, 401);
      }
    }
    const placed = await c.var.front.directory.lookup(email);
    if (!placed) return c.json({ error: 'not_allowed' }, 403);
    const sessionToken = await c.var.front.household(placed.household_id).createSession({
      kind: 'phone',
      member_id: placed.member_id,
      device_name: body.device_name ?? null,
      user_agent: c.req.header('user-agent') ?? null,
    });
    if (!sessionToken) return c.json({ error: 'not_allowed' }, 403);
    const token = await scopedCredential(placed.household_id, sessionToken, c.env.SESSION_KEY);
    return c.json({ token, household_id: placed.household_id, member_id: placed.member_id });
  });

  // ---- JSON endpoints --------------------------------------------------------------------------------

  // Local development only: "Sign in as Morgan" on the sign-in page. It is answered by the front, not by the household the cookie
  // names: a browser keeps one cookie per host (not per port), so a cookie for another local household must not decide where this
  // goes. The household is the front's devHousehold; a household that is not set up answers 503 before anything is signed.
  app.post(
    '/api/auth/dev-signin',
    async (c, next) => (devHouseholdOf(c) === null ? c.json({ error: 'not_found' }, 404) : next()),
    zValidator('json', devSignInBody),
    async (c) => {
      const householdId = devHouseholdOf(c)!;
      const body = c.req.valid('json');
      const rpc = c.var.front.household(householdId);
      const status = await rpc.status();
      if (!status.available) return c.json({ error: 'household_unavailable' }, 503);
      if (!status.setUp) return c.json({ error: 'household_not_set_up', message: 'Household not set up — run npm run household:import' }, 503);
      const member = await rpc.signInMember(body.member_id);
      if (!member) return c.json({ error: 'unknown_member' }, 400);
      const done = await signInAs(c, householdId, member.member_id, body.next ?? '/');
      if (done.kind !== 'signed_in') return c.json({ error: 'not_allowed' }, 403);
      return c.json({ ok: true, member_id: member.member_id, next: done.next });
    },
  );

  /** Asks for a code and a one-tap link. Always the same answer for a well-formed address (no account enumeration). */
  app.post('/api/auth/email/start', zValidator('json', emailStartBody), async (c) => {
    if (!emailSignInOn(c.env)) return c.json(NOT_FOUND, 404);
    const body = c.req.valid('json');
    const outcome = await startEmailSignIn(c, body.email, safeNext(body.next));
    if (outcome === 'invalid') return c.json({ error: 'invalid_email' }, 400);
    return c.json(EMAIL_SENT);
  });

  app.post('/api/auth/email/verify', zValidator('json', emailVerifyBody), async (c) => {
    if (!emailSignInOn(c.env)) return c.json(NOT_FOUND, 404);
    if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) return c.json({ error: 'rate_limited' }, 429);
    const { code } = c.req.valid('json');
    if (!SIX_DIGITS.test(code)) return c.json({ error: 'wrong_code' }, 400);
    const result = await checkEmailCode(c, code);
    if (result.kind === 'ok') {
      clearFlow(c, SIGNIN);
      return jsonOutcome(c, await completeSignIn(c, result.email, result.next));
    }
    if (result.kind === 'expired') return c.json({ error: 'expired' }, 410);
    if (result.kind === 'too_many') return c.json({ error: 'too_many' }, 429);
    return c.json({ error: 'wrong_code' }, 401);
  });

  // ---- pairing ---------------------------------------------------------------------------------------

  app.post('/api/auth/pair/start', zValidator('json', pairStartBody), async (c) => {
    c.header('cache-control', 'no-store');
    if (!(await burstLimit(c.env, c.var.front.lobby, 'pair', clientIp(c)))) return c.json({ error: 'rate_limited' }, 429);
    const started = await startFor(c, c.req.valid('json').from, null);
    if (!started.ok) return c.json({ error: 'too_many_pairings' }, 429);
    const { pairing } = started;
    setFlow(c, PAIR, pairing.secret, PAIR_TTL / 1000, 'Strict');
    const body: PairStartResponse = {
      pairing_id: pairing.pairing_id,
      code: pairing.code,
      expires_at: pairing.expires_at,
      qr_url: `/pair/approve?code=${pairing.code}`,
    };
    return c.json(body);
  });

  app.get('/api/auth/pair/poll', async (c) => {
    c.header('cache-control', 'no-store');
    const secret = getFlow(c, PAIR);
    const row = isToken(secret) ? await c.var.front.lobby.pairBySecret(await pairSecretHash(secret, c.env.SESSION_KEY)) : null;
    const status: PairPollResponse['status'] = !row || row.expires_at <= Date.now() ? 'expired' : row.status;
    return c.json({ status } satisfies PairPollResponse);
  });

  /** The new device takes its session once approved: the approval named the household, the member (phone) or the frame. */
  app.post('/api/auth/pair/claim', async (c) => {
    c.header('cache-control', 'no-store');
    const secret = getFlow(c, PAIR);
    const row = isToken(secret) ? await c.var.front.lobby.pairClaim(await pairSecretHash(secret, c.env.SESSION_KEY), Date.now()) : null;
    if (!row || row.status !== 'claimed' || !row.household_id || !row.kind) return c.json({ error: 'not_approved' }, 400);
    const kind = row.kind;
    const token = await c.var.front.household(row.household_id).createSession({
      kind,
      member_id: kind === 'phone' ? row.approved_by : null,
      device_name: row.device_name,
      user_agent: row.user_agent,
    });
    if (!token) return c.json({ error: 'not_allowed' }, 403);
    await setSessionCookie(c, row.household_id, token, kind);
    clearFlow(c, PAIR);
    return c.json({ ok: true, next: safeNext(row.next_path) });
  });

  // ---- local development ----------------------------------------------------------------------------

  /** The mail the console sender kept (ENV=local only): what the local tests and a developer read. */
  app.get('/api/test/mail', async (c) => {
    if (c.env.ENV !== 'local') return c.json(NOT_FOUND, 404);
    return c.json({ messages: await c.var.front.lobby.mailList() });
  });

  return app;
}
