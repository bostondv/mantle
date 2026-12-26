// Native mobile sign-in exchange routes:
//  - GET  /auth/mobile/complete       (cookie-authenticated browser -> mints 120s single-use code, redirects to app scheme)
//  - POST /api/auth/mobile/code       (cookie-authenticated same-origin -> mints 120s single-use code as JSON)
//  - POST /api/auth/mobile/exchange   (CORS-enabled for Capacitor origins, rate-limited -> swaps code for Bearer credential)
//  - POST /api/auth/mobile/dev-signin (ENV=local mock identity only -> mints Bearer credential for local dev household)
// Never log raw codes, tokens, or session credentials.
import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { isTrustedNativeOrigin } from '../auth/bearer.ts';
import { sessionCookieName } from '../auth/cookie.ts';
import { clientIp } from '../auth/session.ts';
import { parseCredential, scopedCredential } from '../household/id.ts';
import { fromBase64Url, hmacHex, randomToken, toBase64Url } from '../lib/crypto.ts';
import { burstLimit } from '../lib/ratelimit.ts';
import { identityFor } from '../providers/identity.ts';
import { householdOf, type FrontEnv } from './context.ts';

export const MOBILE_CODE_TTL_MS = 120_000;
export const MOBILE_CALLBACK_URL = 'app.mantle.mobile://auth/callback';

const MAX_BODY_BYTES = 4096;
const CODE_PATTERN = /^[0-9a-f]{64}$/;

const exchangeBody = z.object({ code: z.string().regex(CODE_PATTERN) });
const devMobileSignInBody = z.object({ member_id: z.string().min(1).max(40).optional() });

const enc = new TextEncoder();
const dec = new TextDecoder();

const mobileCodeHash = (code: string, key: string) => hmacHex(`mobilecode:${code}`, key);

async function deriveSealKey(sessionKey: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`mobile-code-seal:${sessionKey}`));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function sealCredential(value: string, sessionKey: string): Promise<string> {
  const key = await deriveSealKey(sessionKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(value));
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ct))}`;
}

async function unsealCredential(sealed: string, sessionKey: string): Promise<string | null> {
  const dot = sealed.indexOf('.');
  if (dot < 1) return null;
  try {
    const key = await deriveSealKey(sessionKey);
    const iv = fromBase64Url(sealed.slice(0, dot));
    const ct = fromBase64Url(sealed.slice(dot + 1));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return dec.decode(pt);
  } catch {
    return null;
  }
}

async function currentCookiePhoneSession(c: Context<FrontEnv>): Promise<{ householdId: string; memberId: string } | null> {
  const raw = getCookie(c, sessionCookieName(c.req.url, c.env));
  if (!raw) return null;
  const credential = await parseCredential(raw, c.env.SESSION_KEY);
  const householdId = await householdOf(raw, c.env);
  if (!credential || !householdId) return null;
  const session = await c.var.front.household(householdId).session(credential.token);
  if (!session || session.kind !== 'phone' || !session.member_id) return null;
  return { householdId, memberId: session.member_id };
}

async function mintMobileCode(
  c: Context<FrontEnv>,
  householdId: string,
  memberId: string,
): Promise<{ code: string; expires_in: number } | null> {
  const sessionToken = await c.var.front.household(householdId).createSession({
    kind: 'phone',
    member_id: memberId,
    device_name: 'Mantle Mobile',
    user_agent: c.req.header('user-agent') ?? null,
  });
  if (!sessionToken) return null;
  const scoped = await scopedCredential(householdId, sessionToken, c.env.SESSION_KEY);
  const code = randomToken(32);
  const now = Date.now();
  await c.var.front.lobby.mobileCodeCreate(await mobileCodeHash(code, c.env.SESSION_KEY), {
    token: await sealCredential(scoped, c.env.SESSION_KEY),
    household_id: householdId,
    member_id: memberId,
    expires_at: now + MOBILE_CODE_TTL_MS,
  });
  return { code, expires_in: Math.floor(MOBILE_CODE_TTL_MS / 1000) };
}

function allowNativeOrSameOrigin(c: Context<FrontEnv>): boolean {
  const origin = c.req.header('origin');
  if (origin === undefined) return true;
  if (origin === new URL(c.req.url).origin) return true;
  return isTrustedNativeOrigin(origin, c.env);
}

function isJsonRequest(c: Context<FrontEnv>): boolean {
  return (c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json');
}

export function mobileAuthRoutes(): Hono<FrontEnv> {
  const app = new Hono<FrontEnv>();

  app.get('/auth/mobile/complete', async (c) => {
    c.header('cache-control', 'no-store');
    const who = await currentCookiePhoneSession(c);
    if (!who) {
      return c.redirect(`/signin?next=${encodeURIComponent('/auth/mobile/complete')}`, 302);
    }
    if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) {
      return c.text('Too many requests', 429);
    }
    const minted = await mintMobileCode(c, who.householdId, who.memberId);
    if (!minted) return c.text('Forbidden', 403);
    return c.redirect(`${MOBILE_CALLBACK_URL}?code=${encodeURIComponent(minted.code)}`, 302);
  });

  app.post(
    '/api/auth/mobile/code',
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    async (c) => {
      c.header('cache-control', 'no-store');
      if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: 'bad_origin' }, 403);
      if (!isJsonRequest(c)) return c.json({ error: 'bad_content_type' }, 415);
      const who = await currentCookiePhoneSession(c);
      if (!who) return c.json({ error: 'unauthorized' }, 401);
      if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) {
        return c.json({ error: 'rate_limited' }, 429);
      }
      const minted = await mintMobileCode(c, who.householdId, who.memberId);
      if (!minted) return c.json({ error: 'not_allowed' }, 403);
      return c.json({
        code: minted.code,
        expires_in: minted.expires_in,
        redirect_url: `${MOBILE_CALLBACK_URL}?code=${encodeURIComponent(minted.code)}`,
      });
    },
  );

  app.post(
    '/api/auth/mobile/exchange',
    async (c, next) => {
      c.header('cache-control', 'no-store');
      if (!allowNativeOrSameOrigin(c)) return c.json({ error: 'bad_origin' }, 403);
      if (!isJsonRequest(c)) return c.json({ error: 'bad_content_type' }, 415);
      await next();
    },
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    zValidator('json', exchangeBody),
    async (c) => {
      if (!(await burstLimit(c.env, c.var.front.lobby, 'login', clientIp(c)))) {
        return c.json({ error: 'rate_limited' }, 429);
      }
      const { code } = c.req.valid('json');
      const entry = await c.var.front.lobby.mobileCodeConsume(await mobileCodeHash(code, c.env.SESSION_KEY), Date.now());
      if (!entry) return c.json({ error: 'invalid_code' }, 401);
      if (await c.var.front.lobby.isTombstoned(entry.household_id)) {
        return c.json({ error: 'household_deleted' }, 410);
      }
      const token = await unsealCredential(entry.token, c.env.SESSION_KEY);
      if (!token) return c.json({ error: 'invalid_code' }, 401);
      return c.json({ token, household_id: entry.household_id, member_id: entry.member_id });
    },
  );

  app.post(
    '/api/auth/mobile/dev-signin',
    async (c, next) => {
      c.header('cache-control', 'no-store');
      if (!identityFor(c.env).allowsDevSignIn() || c.var.front.devHousehold === null) {
        return c.json({ error: 'not_found' }, 404);
      }
      if (!allowNativeOrSameOrigin(c)) return c.json({ error: 'bad_origin' }, 403);
      if (!isJsonRequest(c)) return c.json({ error: 'bad_content_type' }, 415);
      await next();
    },
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) }),
    zValidator('json', devMobileSignInBody),
    async (c) => {
      const householdId = c.var.front.devHousehold!;
      const rpc = c.var.front.household(householdId);
      const status = await rpc.status();
      if (!status.available) return c.json({ error: 'household_unavailable' }, 503);
      if (!status.setUp) return c.json({ error: 'household_not_set_up', message: 'Household not set up — run npm run household:import' }, 503);
      const requestedId = c.req.valid('json').member_id;
      let memberId: string | null = null;
      if (requestedId) {
        const target = await rpc.signInMember(requestedId);
        memberId = target?.member_id ?? null;
      } else {
        const adults = await rpc.signInMembers();
        memberId = adults[0]?.id ?? null;
      }
      if (!memberId) return c.json({ error: 'unknown_member' }, 400);
      const sessionToken = await rpc.createSession({
        kind: 'phone',
        member_id: memberId,
        device_name: 'Mantle Mobile (Dev)',
        user_agent: c.req.header('user-agent') ?? null,
      });
      if (!sessionToken) return c.json({ error: 'not_allowed' }, 403);
      const token = await scopedCredential(householdId, sessionToken, c.env.SESSION_KEY);
      return c.json({ token, household_id: householdId, member_id: memberId });
    },
  );

  return app;
}
