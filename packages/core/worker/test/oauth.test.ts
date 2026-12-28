import { isRegisteredRedirect } from '../src/oauth/clients.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exports } from 'cloudflare:workers';
import { pkceChallenge } from '../src/lib/crypto.ts';
import { env, frameSignedIn, frontFetch, kidSignedIn, ORIGIN, signedInRequest, type SignedIn } from './helpers.ts';

const VERIFIER = 'v'.repeat(64);
const REDIRECT = 'https://app.example/callback';
const RESOURCE = `${ORIGIN}/mcp`;

const send = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${ORIGIN}${path}`, { redirect: 'manual', ...init }));

async function register(redirects: string[] = [REDIRECT], name = 'Test app'): Promise<string> {
  const res = await send('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: redirects }) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

async function authorizeQuery(clientId: string, extra: Record<string, string> = {}): Promise<string> {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: await pkceChallenge(VERIFIER),
    code_challenge_method: 'S256',
    state: 'st&1',
    resource: RESOURCE,
    ...extra,
  }).toString();
}

const requestOf = (html: string) => /name="request" value="([^"]+)"/.exec(html)![1]!;

function consent(as: SignedIn, fields: Record<string, string>, origin = ORIGIN) {
  return send('/oauth/authorize', {
    method: 'POST',
    headers: { cookie: as.cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

/** A signed-in adult approves: the code the app gets back. */
async function approve(as: SignedIn, clientId: string, scope = 'read'): Promise<string> {
  const page = await as.get(`/oauth/authorize?${await authorizeQuery(clientId)}`);
  expect(page.status).toBe(200);
  const res = await consent(as, { request: requestOf(await page.text()), scope, action: 'allow' });
  expect(res.status).toBe(303);
  return new URL(res.headers.get('location')!).searchParams.get('code')!;
}

const token = (fields: Record<string, string>) =>
  send('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

const exchange = (clientId: string, code: string, extra: Record<string, string> = {}) =>
  token({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER, resource: RESOURCE, ...extra });

const refresh = (clientId: string, refreshToken: string) => token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });

interface Tokens {
  access_token: string;
  refresh_token: string;
  scope: string;
  expires_in: number;
}

async function connect(as: SignedIn, scope = 'read') {
  const clientId = await register();
  const res = await exchange(clientId, await approve(as, clientId, scope));
  expect(res.status).toBe(200);
  return { clientId, ...((await res.json()) as Tokens) };
}

const listTools = (bearer: string) =>
  send('/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });

const toolNames = async (bearer: string) => ((await (await listTools(bearer)).json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('discovery', () => {
  it('a 401 from /mcp points at the resource metadata, which names this server as its authorization server', async () => {
    const refused = await send('/mcp', { method: 'POST' });
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="read read_write"`);
    const bad = await listTools('home.0000000000000000.nothing');
    expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"');

    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const res = await send(path);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(await res.json()).toMatchObject({ resource: RESOURCE, authorization_servers: [ORIGIN] });
    }
    expect(await (await send('/.well-known/oauth-authorization-server')).json()).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });
});

describe('signing in', () => {
  it('gives tokens that call /mcp with the chosen scope, listed in Connected apps and revocable there', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    const page = await as.get(`/oauth/authorize?${await authorizeQuery(clientId)}`);
    expect(page.headers.get('content-security-policy')).toContain("form-action 'self' https:");
    expect(page.headers.get('referrer-policy')).toBe('same-origin');
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    const html = await page.text();
    expect(html).toContain('Test app');
    expect(html).toContain('app.example');

    const res = await consent(as, { request: requestOf(html), scope: 'read', action: 'allow' });
    const back = new URL(res.headers.get('location')!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('st&1');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);

    const issued = (await (await exchange(clientId, back.searchParams.get('code')!)).json()) as Tokens;
    expect(issued).toMatchObject({ scope: 'read', expires_in: 3600 });
    const reading = await toolNames(issued.access_token);
    const writer = await connect(as, 'read_write');
    expect((await toolNames(writer.access_token)).length).toBeGreaterThan(reading.length);

    const listed = await as.json<{ apps: { id: string; name: string; redirect_host: string; scope: string }[] }>(await as.get('/api/me/mcp-tokens'));
    expect(listed.apps).toHaveLength(2);
    const app = listed.apps.find((a) => a.scope === 'read')!;
    expect(app).toMatchObject({ name: 'Test app', redirect_host: 'app.example' });
    // another adult cannot disconnect it
    expect((await (await signedInRequest('jamie')).del(`/api/me/mcp-tokens/apps/${app.id}`)).status).toBe(404);
    expect((await as.del(`/api/me/mcp-tokens/apps/${app.id}`)).status).toBe(200);
    expect((await listTools(issued.access_token)).status).toBe(401);
    expect((await refresh(clientId, issued.refresh_token)).status).toBe(400);
  });

  it('keeps only hashes, and the access token stops after an hour', async () => {
    const { access_token, refresh_token } = await connect(await signedInRequest('morgan'));
    const rows = await env.DB.prepare('select access_hash, refresh_hash from oauth_grants').all();
    const stored = JSON.stringify(rows.results);
    expect(stored).not.toContain(access_token.split('.')[2]);
    expect(stored).not.toContain(refresh_token.split('.')[2]);
    await env.DB.prepare('update oauth_grants set access_expires_at = ?').bind(Date.now() - 1).run();
    expect((await listTools(access_token)).status).toBe(401);
  });

  it('sends a signed-out visitor through sign-in and back, and refuses kids and frames', async () => {
    const path = `/oauth/authorize?${await authorizeQuery(await register())}`;
    const out = await send(path);
    expect(out.status).toBe(302);
    expect(out.headers.get('location')).toBe(`/signin?next=${encodeURIComponent(path)}`);
    for (const as of [await frameSignedIn(), await kidSignedIn('riley')]) expect((await as.get(path)).status).toBe(403);
  });

  it('is revoked when the member can no longer sign in', async () => {
    const jamie = await signedInRequest('jamie');
    const connected = await connect(jamie);
    expect((await (await signedInRequest('morgan')).patch('/api/household/members/jamie', { email: 'new-jamie@example.com' })).status).toBe(200);
    expect((await listTools(connected.access_token)).status).toBe(401);
    expect((await refresh(connected.clientId, connected.refresh_token)).status).toBe(400);
    expect((await env.DB.prepare("select id from oauth_grants where member_id = 'jamie'").all()).results).toHaveLength(0);
  });
});

describe('redirect addresses', () => {
  it('must match a registered one exactly, and nothing is sent anywhere else', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    for (const redirect_uri of [`${REDIRECT}/`, `${REDIRECT}?x=1`, 'https://app.example:444/callback', 'https://evil.example/callback', '']) {
      const res = await as.get(`/oauth/authorize?${await authorizeQuery(clientId, { redirect_uri })}`);
      expect(res.status, redirect_uri).toBe(400);
      expect(res.headers.get('location')).toBeNull();
    }
    const unknown = await as.get(`/oauth/authorize?${await authorizeQuery('dc_nothing')}`);
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get('location')).toBeNull();
  });

  it('a bad request is not redirected on its own (no open redirect): the page offers the way back', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    for (const [extra, error] of [
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: '' }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ resource: 'https://elsewhere.example/mcp' }, 'invalid_target'],
    ] as const) {
      const res = await as.get(`/oauth/authorize?${await authorizeQuery(clientId, extra)}`);
      expect(res.status, error).toBe(400);
      expect(res.headers.get('location')).toBeNull();
      expect(await res.text()).toContain(`error=${error}`);
    }
  });

  it('registration takes https and loopback addresses only', async () => {
    for (const uri of ['http://app.example/cb', 'javascript:alert(1)', 'https://user:pw@app.example/cb', 'https://app.example/cb#frag', 'myapp://cb']) {
      const res = await send('/oauth/register', { method: 'POST', body: JSON.stringify({ redirect_uris: [uri] }) });
      expect(res.status, uri).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_redirect_uri' });
    }
    await register(['http://127.0.0.1:6274/oauth/callback']);
  });
});

describe('codes and refresh tokens', () => {
  it('a code works once; presented again it revokes what it made', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    const code = await approve(as, clientId);
    const first = (await (await exchange(clientId, code)).json()) as Tokens;
    const second = await exchange(clientId, code);
    expect(second.status).toBe(400);
    expect(await second.json()).toEqual({ error: 'invalid_grant' });
    expect((await listTools(first.access_token)).status).toBe(401);
  });

  it('a code expires', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    const code = await approve(as, clientId);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 121_000);
    expect((await exchange(clientId, code)).status).toBe(400);
  });

  it('a code needs its verifier, client, redirect address and resource', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    const wrong: Record<string, string>[] = [{ code_verifier: 'w'.repeat(64) }, { client_id: await register() }, { redirect_uri: `${REDIRECT}/` }];
    for (const extra of wrong) {
      expect((await exchange(clientId, await approve(as, clientId), extra)).status).toBe(400);
    }
    const res = await exchange(clientId, await approve(as, clientId), { resource: 'https://elsewhere.example/mcp' });
    expect(await res.json()).toEqual({ error: 'invalid_target' });
  });

  it('refresh rotates both tokens; a used one revokes the grant', async () => {
    const first = await connect(await signedInRequest('morgan'));
    const res = await refresh(first.clientId, first.refresh_token);
    expect(res.status).toBe(200);
    const next = (await res.json()) as Tokens;
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect((await listTools(first.access_token)).status).toBe(401);
    expect((await listTools(next.access_token)).status).toBe(200);

    expect((await refresh(first.clientId, first.refresh_token)).status).toBe(400);
    expect((await listTools(next.access_token)).status).toBe(401);
    expect((await refresh(first.clientId, next.refresh_token)).status).toBe(400);
  });

  it('a refresh token belongs to its client', async () => {
    const first = await connect(await signedInRequest('morgan'));
    expect((await refresh(await register(), first.refresh_token)).status).toBe(400);
    expect((await refresh(first.clientId, first.refresh_token)).status).toBe(200);
  });
});

describe('consent cannot be forged', () => {
  it('needs this origin, the signed request and the session it was shown to', async () => {
    const morgan = await signedInRequest('morgan');
    const clientId = await register();
    const request = requestOf(await (await morgan.get(`/oauth/authorize?${await authorizeQuery(clientId)}`)).text());
    const fields = { request, scope: 'read', action: 'allow' };
    for (const res of [
      await consent(morgan, fields, 'https://evil.example'),
      await consent(morgan, fields, 'null'),
      await consent(morgan, { ...fields, request: `x${request}` }),
      await consent(morgan, { scope: 'read', action: 'allow' }),
      await consent(await signedInRequest('jamie'), fields),
    ]) {
      expect(res.status).toBe(403);
      expect(res.headers.get('location')).toBeNull();
    }
    const denied = await consent(morgan, { request, action: 'deny' });
    const back = new URL(denied.headers.get('location')!);
    expect([back.searchParams.get('error'), back.searchParams.get('iss'), back.searchParams.get('code')]).toEqual(['access_denied', ORIGIN, null]);
  });

  it('cannot widen an app that asked only to read', async () => {
    const as = await signedInRequest('morgan');
    const clientId = await register();
    const html = await (await as.get(`/oauth/authorize?${await authorizeQuery(clientId, { scope: 'read' })}`)).text();
    expect(html).not.toContain('value="read_write"');
    const res = await consent(as, { request: requestOf(html), scope: 'read_write', action: 'allow' });
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    expect(await (await exchange(clientId, code)).json()).toMatchObject({ scope: 'read' });
  });
});

describe('client metadata documents', () => {
  const URL_ID = 'https://client.example/oauth/metadata.json';
  const document = { client_id: URL_ID, client_name: 'Claude', redirect_uris: [REDIRECT] };

  /** The network the Worker sees: DNS over HTTPS answering `address`, and the document. Returns the fetched addresses. */
  function network(body: unknown, address = '93.184.216.34', status = 200) {
    const fetched: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://cloudflare-dns.com/')) return Response.json({ Answer: [{ type: url.endsWith('type=A') ? 1 : 28, data: url.endsWith('type=A') ? address : '2606:2800::1' }] });
      fetched.push(url);
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: status === 302 ? { location: 'https://other.example/m.json' } : {} });
    });
    return fetched;
  }

  const open = async (clientId: string) => {
    const front = frontFetch();
    const as = await signedInRequest('morgan');
    return front(new Request(`${ORIGIN}/oauth/authorize?${await authorizeQuery(clientId)}`, { headers: { cookie: as.cookie } }));
  };

  it('signs in an app known by its metadata address', async () => {
    network(document);
    const res = await open(URL_ID);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Connect Claude?');
  });

  it('refuses a document that is not its own, too large, redirected or missing redirect addresses', async () => {
    for (const [body, status] of [
      [{ ...document, client_id: 'https://other.example/m.json' }, 200],
      [{ ...document, padding: 'x'.repeat(11 * 1024) }, 200],
      [document, 302],
      [{ client_id: URL_ID }, 200],
      ['not json', 200],
    ] as const) {
      network(body, undefined, status);
      expect((await open(URL_ID)).status).toBe(400);
      vi.restoreAllMocks();
    }
  });

  it('never fetches over http or from a private address', async () => {
    const fetched = network(document, '10.0.0.1');
    for (const id of [URL_ID, 'http://client.example/m.json', 'https://127.0.0.1/m.json', 'https://[::1]/m.json', 'https://169.254.169.254/latest', 'https://localhost/m.json']) {
      expect((await open(id)).status, id).toBe(400);
    }
    expect(fetched).toEqual([]);
  });

  it('gives up on a slow server', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}));
    expect((await open(URL_ID)).status).toBe(400);
  }, 15_000);

  it('fetches nothing for a signed-out visitor', async () => {
    const fetched = network(document);
    const res = await frontFetch()(new Request(`${ORIGIN}/oauth/authorize?${await authorizeQuery(URL_ID)}`));
    expect(res.status).toBe(302);
    expect(fetched).toEqual([]);
  });
});

describe('rate limits', () => {
  const from = (front: ReturnType<typeof frontFetch>, ip: string, path: string, body: string, type: string) =>
    front(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': type, 'cf-connecting-ip': ip }, body }));

  it('limits registrations per address', async () => {
    const front = frontFetch({ ENV: 'production' });
    const body = JSON.stringify({ redirect_uris: [REDIRECT] });
    for (let i = 0; i < 20; i++) expect((await from(front, '203.0.113.7', '/oauth/register', body, 'application/json')).status).toBe(201);
    expect((await from(front, '203.0.113.7', '/oauth/register', body, 'application/json')).status).toBe(429);
    expect((await from(front, '203.0.113.8', '/oauth/register', body, 'application/json')).status).toBe(201);
  });

  it('limits token requests per address', async () => {
    const front = frontFetch({ ENV: 'production' });
    const statuses: number[] = [];
    for (let i = 0; i < 301; i++) statuses.push((await from(front, '203.0.113.9', '/oauth/token', 'grant_type=nothing', 'application/x-www-form-urlencoded')).status);
    expect(statuses.filter((s) => s === 400)).toHaveLength(300);
    expect(statuses.at(-1)).toBe(429);
  });
});


describe('a desktop app on a free port', () => {
  const registered = ['http://localhost/callback', 'https://app.example/callback'];

  it('may return to any port of a registered loopback address', () => {
    expect(isRegisteredRedirect(registered, 'http://localhost:59020/callback')).toBe(true);
  });

  it('may not change anything else', () => {
    for (const asked of [
      'http://localhost:59020/other',
      'http://localhost:59020/callback?x=1',
      'http://127.0.0.1:59020/callback',
      'http://localhost.evil.example:59020/callback',
      'http://user@localhost:59020/callback',
      'https://app.example:444/callback',
    ]) {
      expect(isRegisteredRedirect(registered, asked), asked).toBe(false);
    }
  });
});
