/** @jsxImportSource hono/jsx */
// OAuth sign-in for hosted assistants (MCP authorization): discovery, client registration, the consent page and the token
// endpoint. They live in the front because a code is exchanged before any household is known: clients and codes are in the
// lobby, grants in the household (oauth/grants.ts). The protocol is written here: the MCP SDK has no authorization server,
// and @cloudflare/workers-oauth-provider needs its own KV namespace.
import { oauthMetadataResponse } from '@modelcontextprotocol/server';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { sessionCookieName } from '../auth/cookie.ts';
import { signinPath } from '../auth/next.ts';
import { clientIp } from '../auth/session.ts';
import { parseCredential, scopedCredential } from '../household/id.ts';
import { fromBase64Url, pkceChallenge, randomToken, signValue, toBase64Url, verifySigned } from '../lib/crypto.ts';
import { hourlyCap } from '../lib/ratelimit.ts';
import { hashMcpSecret } from '../mcp/token.ts';
import { cleanName, clientMetadata, findClient, isRegisteredRedirect } from '../oauth/clients.ts';
import { ACCESS_TTL_MS, type IssuedTokens } from '../oauth/grants.ts';
import { RESOURCE_METADATA_PATH, resourceOf, SERVER_METADATA_PATH, serverMetadata } from '../oauth/metadata.ts';
import type { FrontEnv } from './context.ts';
import { ConsentPage, MessagePage } from './views.tsx';

export const CODE_TTL_MS = 120_000;
const CONSENT_TTL_MS = 10 * 60_000;
export const REGISTRATIONS_PER_IP_HOUR = 20;
/** Hosted assistants refresh from a few shared addresses, so this is generous; it only stops floods. */
export const TOKEN_REQUESTS_PER_IP_MINUTE = 300;
export const AUTHORIZE_PER_IP_MINUTE = 30;
const MAX_BODY = 16 * 1024;

const originOf = (c: Context<FrontEnv>) => new URL(c.req.url).origin;
const limited = (c: Context<FrontEnv>, key: string, limit: number, windowMs: number) =>
  c.var.front.lobby.hit(`oauth:${key}:${clientIp(c)}`, limit, windowMs, Date.now());

type ErrorStatus = 400 | 401 | 413 | 429;
const oauthError = (c: Context<FrontEnv>, error: string, status: ErrorStatus = 400) => c.json({ error }, status);
const tooLarge = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: 'invalid_request' }, 413) });

export const oauthRoutes = new Hono<FrontEnv>();

// ---- discovery -------------------------------------------------------------------------------------------

function metadata(c: Context<FrontEnv>, path: string): Response {
  const origin = originOf(c);
  const res = oauthMetadataResponse(new Request(`${origin}${path}`, { method: c.req.method }), {
    oauthMetadata: serverMetadata(origin),
    resourceServerUrl: new URL(resourceOf(origin)),
    scopesSupported: serverMetadata(origin).scopes_supported,
    resourceName: 'Mantle',
  })!;
  return new Response(res.body, res); // a copy: the headers middleware sets headers on it
}

// clients look for the resource's document under its path first, older ones at the root
oauthRoutes.all(`${RESOURCE_METADATA_PATH}/mcp`, (c) => metadata(c, `${RESOURCE_METADATA_PATH}/mcp`));
oauthRoutes.all(RESOURCE_METADATA_PATH, (c) => metadata(c, `${RESOURCE_METADATA_PATH}/mcp`));
oauthRoutes.all(SERVER_METADATA_PATH, (c) => metadata(c, SERVER_METADATA_PATH));

// browser-based clients call these from their own origin; neither reads a cookie
const anyOrigin = cors({ origin: '*', allowMethods: ['POST', 'OPTIONS'] });
oauthRoutes.use('/oauth/register', anyOrigin);
oauthRoutes.use('/oauth/token', anyOrigin);

// ---- registration (RFC 7591), for clients without a metadata document --------------------------------------

oauthRoutes.post('/oauth/register', tooLarge, async (c) => {
  c.header('cache-control', 'no-store');
  if (!(await limited(c, 'register', hourlyCap(c.env, REGISTRATIONS_PER_IP_HOUR), 3_600_000))) return oauthError(c, 'too_many_requests', 429);
  const parsed = clientMetadata.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const badUri = parsed.error.issues.some((i) => i.path[0] === 'redirect_uris');
    return oauthError(c, badUri ? 'invalid_redirect_uri' : 'invalid_client_metadata');
  }
  const now = Date.now();
  const client = { client_id: `dc_${randomToken(16)}`, name: cleanName(parsed.data.client_name), redirect_uris: parsed.data.redirect_uris };
  await c.var.front.lobby.oauthClientCreate(client, now);
  return c.json(
    {
      client_id: client.client_id,
      client_id_issued_at: Math.floor(now / 1000),
      client_name: client.name,
      redirect_uris: client.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  );
});

// ---- consent ---------------------------------------------------------------------------------------------

/** What the consent form carries back, signed: the checked request, and the session that was shown it. */
const consentSchema = z.object({
  kind: z.literal('oauth-consent'),
  session: z.string(),
  client_id: z.string(),
  client_name: z.string(),
  redirect_uri: z.string(),
  state: z.string().nullable(),
  code_challenge: z.string(),
  write: z.boolean(),
  exp: z.number(),
});
type Consent = z.infer<typeof consentSchema>;

const sealConsent = (consent: Consent, key: string) => signValue(toBase64Url(JSON.stringify(consent)), key);

async function openConsent(sealed: string, key: string): Promise<Consent | null> {
  const value = await verifySigned(sealed, key);
  if (value === null) return null;
  try {
    const parsed = consentSchema.safeParse(JSON.parse(new TextDecoder().decode(fromBase64Url(value))));
    return parsed.success && parsed.data.exp > Date.now() ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The signed-in adult, `'other'` for a session that cannot connect apps (a frame, a kid), null when signed out. */
async function adultSession(c: Context<FrontEnv>) {
  const value = getCookie(c, sessionCookieName(c.req.url, c.env));
  const credential = value ? await parseCredential(value, c.env.SESSION_KEY) : null;
  if (!credential || (await c.var.front.lobby.isTombstoned(credential.id))) return null;
  const household = c.var.front.household(credential.id);
  const session = await household.session(credential.token);
  if (!session) return null;
  const member = session.kind === 'phone' && session.member_id ? await household.signInMember(session.member_id) : null;
  return member ? { household_id: credential.id, session_id: session.id, member_id: member.member_id, name: member.name } : 'other';
}

const refuse = (c: Context<FrontEnv>, body: string, status: 400 | 403 | 429 = 400) =>
  c.html(<MessagePage title="Cannot connect this app" body={body} back={{ href: '/', label: 'Open Mantle' }} />, status);
const ADULTS_ONLY = 'Sign in as an adult of the family on your own phone or computer to connect an app.';

/** The address that sends the browser back to the app, with `iss` (RFC 9207). */
function back(redirectUri: string, issuer: string, state: string | null, result: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(result)) url.searchParams.set(name, value);
  if (state !== null) url.searchParams.set('state', state);
  url.searchParams.set('iss', issuer);
  return url.href;
}

oauthRoutes.get('/oauth/authorize', async (c) => {
  c.header('cache-control', 'no-store');
  const url = new URL(c.req.url);
  const q = url.searchParams;
  if (!(await limited(c, 'authorize', hourlyCap(c.env, AUTHORIZE_PER_IP_MINUTE), 60_000))) return refuse(c, 'Too many tries. Wait a minute and try again.', 429);
  const signedIn = await adultSession(c);
  // signed out first: nothing is fetched for a stranger
  if (signedIn === null) return c.redirect(signinPath(url.pathname + url.search), 302);
  if (signedIn === 'other') return refuse(c, ADULTS_ONLY, 403);

  // until the client and its redirect address are known to match, nothing is ever sent anywhere
  const client = await findClient(c.var.front.lobby, q.get('client_id') ?? '', url.hostname);
  if (!client) return refuse(c, 'This app is not known here. Start connecting again from the app.');
  const redirectUri = q.get('redirect_uri') ?? '';
  if (!isRegisteredRedirect(client.redirect_uris, redirectUri)) return refuse(c, 'This app asked to return to an address it did not register.');

  const state = q.get('state');
  const challenge = q.get('code_challenge') ?? '';
  const resource = q.get('resource');
  const error =
    q.get('response_type') !== 'code'
      ? 'unsupported_response_type'
      : q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || (state?.length ?? 0) > 2048
        ? 'invalid_request'
        : resource !== null && resource !== resourceOf(url.origin)
          ? 'invalid_target'
          : null;
  // anyone can register an address, so a bad request is not redirected on its own: the person chooses to go back
  if (error) {
    return c.html(
      <MessagePage title="Cannot connect this app" body="The app sent a request this site cannot accept." back={{ href: back(redirectUri, url.origin, state, { error }), label: `Return to ${new URL(redirectUri).host}` }} />,
      400,
    );
  }

  const scopes = (q.get('scope') ?? '').split(' ');
  const write = scopes.includes('read_write') || !scopes.includes('read');
  const request = await sealConsent(
    { kind: 'oauth-consent', session: signedIn.session_id, client_id: client.client_id, client_name: client.name, redirect_uri: redirectUri, state, code_challenge: challenge, write, exp: Date.now() + CONSENT_TTL_MS },
    c.env.SESSION_KEY,
  );
  const target = new URL(redirectUri);
  c.set('formAction', target.protocol === 'https:' || target.hostname === '[::1]' ? 'https: http:' : `https: ${target.origin}`);
  return c.html(<ConsentPage name={client.name} host={target.host} member={signedIn.name} write={write} request={request} />);
});

oauthRoutes.post('/oauth/authorize', tooLarge, async (c) => {
  c.header('cache-control', 'no-store');
  // the form posts natively: same origin, and the signed request bound to this session
  if (c.req.header('origin') !== originOf(c)) return refuse(c, 'This request did not come from this site.', 403);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const signedIn = await adultSession(c);
  if (signedIn === null || signedIn === 'other') return refuse(c, ADULTS_ONLY, 403);
  const consent = typeof form.request === 'string' ? await openConsent(form.request, c.env.SESSION_KEY) : null;
  if (!consent || consent.session !== signedIn.session_id) return refuse(c, 'This page has expired. Start connecting again from the app.', 403);

  const issuer = originOf(c);
  if (form.action !== 'allow') return c.redirect(back(consent.redirect_uri, issuer, consent.state, { error: 'access_denied' }), 303);

  const code = `fdc_${randomToken(32)}`;
  await c.var.front.lobby.oauthCodeCreate(
    await hashMcpSecret(code),
    {
      client_id: consent.client_id,
      client_name: consent.client_name,
      redirect_uri: consent.redirect_uri,
      code_challenge: consent.code_challenge,
      scope: consent.write && form.scope === 'read_write' ? 'read_write' : 'read',
      household_id: signedIn.household_id,
      member_id: signedIn.member_id,
      grant_id: `og_${randomToken(12)}`,
    },
    Date.now() + CODE_TTL_MS,
  );
  return c.redirect(back(consent.redirect_uri, issuer, consent.state, { code }), 303);
});

// ---- tokens ----------------------------------------------------------------------------------------------

async function tokens(c: Context<FrontEnv>, householdId: string, issued: IssuedTokens): Promise<Response> {
  return c.json({
    access_token: await scopedCredential(householdId, issued.access, c.env.SESSION_KEY),
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: await scopedCredential(householdId, issued.refresh, c.env.SESSION_KEY),
    scope: issued.scope,
  });
}

async function exchangeCode(c: Context<FrontEnv>, form: Record<string, string>): Promise<Response> {
  const { lobby } = c.var.front;
  const { code, client_id, redirect_uri, code_verifier } = form;
  if (!code || !client_id || !redirect_uri || !code_verifier) return oauthError(c, 'invalid_request');
  const hash = await hashMcpSecret(code);
  const taken = await lobby.oauthCodeTake(hash, Date.now());
  if (taken.status === 'replayed' && !(await lobby.isTombstoned(taken.household_id))) await c.var.front.household(taken.household_id).oauthRevoke(taken.grant_id);
  if (taken.status !== 'ok') return oauthError(c, 'invalid_grant');
  const found = taken.code;
  if (
    found.client_id !== client_id ||
    found.redirect_uri !== redirect_uri ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(code_verifier) ||
    (await pkceChallenge(code_verifier)) !== found.code_challenge ||
    (await lobby.isTombstoned(found.household_id))
  ) {
    return oauthError(c, 'invalid_grant');
  }
  const household = c.var.front.household(found.household_id);
  const issued = await household.oauthGrant({
    grant_id: found.grant_id,
    member_id: found.member_id,
    client_id,
    client_name: found.client_name,
    redirect_host: new URL(redirect_uri).host,
    scope: found.scope,
  });
  if (!issued) return oauthError(c, 'invalid_grant');
  // the code came again while the grant was being made
  if (await lobby.oauthCodeReplayed(hash)) {
    await household.oauthRevoke(found.grant_id);
    return oauthError(c, 'invalid_grant');
  }
  return tokens(c, found.household_id, issued);
}

async function refresh(c: Context<FrontEnv>, form: Record<string, string>): Promise<Response> {
  const { refresh_token, client_id, scope } = form;
  if (!refresh_token || !client_id) return oauthError(c, 'invalid_request');
  const credential = await parseCredential(refresh_token, c.env.SESSION_KEY);
  if (!credential || (await c.var.front.lobby.isTombstoned(credential.id))) return oauthError(c, 'invalid_grant');
  const issued = await c.var.front.household(credential.id).oauthRefresh({ token: credential.token, client_id, scope: scope ?? null });
  return issued ? tokens(c, credential.id, issued) : oauthError(c, 'invalid_grant');
}

oauthRoutes.post('/oauth/token', tooLarge, async (c) => {
  c.header('cache-control', 'no-store');
  if (!(await limited(c, 'token', TOKEN_REQUESTS_PER_IP_MINUTE, 60_000))) return oauthError(c, 'too_many_requests', 429);
  if (!(c.req.header('content-type') ?? '').startsWith('application/x-www-form-urlencoded')) return oauthError(c, 'invalid_request');
  const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
  if (form.resource !== undefined && form.resource !== resourceOf(originOf(c))) return oauthError(c, 'invalid_target');
  if (form.grant_type === 'authorization_code') return exchangeCode(c, form);
  if (form.grant_type === 'refresh_token') return refresh(c, form);
  return oauthError(c, 'unsupported_grant_type');
});
