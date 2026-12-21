import { exports } from 'cloudflare:workers';
import { env } from './helpers.ts';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Draft, ImportTokenCreated, ImportTokenStatus } from '@fd/shared';
import { anonRequest, kidSignedIn, ORIGIN, signedInRequest } from './helpers.ts';
import { putShare, sweepShares, takeShare } from '../src/meals/share.ts';
import { hourlyCap } from '../src/lib/ratelimit.ts';
import { SHARE_PER_HOUSEHOLD_HOUR } from '../src/routes/share.ts';
import { INBOX_PER_HOUSEHOLD_HOUR } from '../src/routes/import-inbox.ts';
import { IMPORT_PER_HOUSEHOLD_MIN } from '../src/routes/import.ts';
import { fillCounter } from './auth-util.ts';
import type { SignedIn } from './helpers.ts';

let jamie: SignedIn;
let morgan: SignedIn;
beforeAll(async () => {
  jamie = await signedInRequest('jamie');
  morgan = await signedInRequest('morgan');
});

/** A request the way the OS or a Shortcut sends it: no Origin header. */
const raw = (path: string, init: RequestInit) => exports.default.fetch(new Request(`${ORIGIN}${path}`, { redirect: 'manual', ...init }));

/** A FormData as a body with its multipart content type (the helpers would otherwise add a JSON one). */
async function multipart(form: FormData): Promise<{ body: ArrayBuffer; headers: Record<string, string> }> {
  const r = new Response(form);
  return { headers: { 'content-type': r.headers.get('content-type')! }, body: await r.arrayBuffer() };
}

async function upload(path: string, as: SignedIn, name: string, type: string, content: string | Uint8Array) {
  const form = new FormData();
  form.append('file', new File([content as never], name, { type }));
  return as.fetch(path, { method: 'POST', ...(await multipart(form)) });
}

const SOUP = "Grandma's lentil soup. 1 cup red lentils, 1 onion, 4 cups stock. Simmer for 25 minutes.";

describe('POST /api/import/file', () => {
  it('reads a .txt file as text', async () => {
    const res = await upload('/api/import/file', jamie, 'soup.txt', 'text/plain', SOUP);
    expect(res.status).toBe(201);
    expect((await jamie.json<Draft>(res)).draft!.title).toBe("Grandma's lentil soup");
  });

  it('reads a .md file, even with an odd content type', async () => {
    const res = await upload('/api/import/file', jamie, 'soup.md', 'application/octet-stream', `# Soup\n\n- ${SOUP}\n`);
    expect(res.status).toBe(201);
    expect((await jamie.json<Draft>(res)).draft!.title).toBe("Grandma's lentil soup");
  });

  it('converts a PDF (mock converter) and extracts the recipe', async () => {
    const res = await upload('/api/import/file', jamie, 'soup.pdf', 'application/pdf', '%PDF-1.4 fake');
    expect(res.status).toBe(201);
    expect((await jamie.json<Draft>(res)).draft!.title).toBe("Grandma's lentil soup");
  });

  it('says clearly when a PDF has no text', async () => {
    const res = await upload('/api/import/file', jamie, 'scan.pdf', 'application/pdf', '%PDF-1.4 EMPTY');
    expect(res.status).toBe(422);
    expect(await jamie.json(res)).toMatchObject({ error: 'no_text_in_file' });
  });

  it('refuses other types, empty files and missing files', async () => {
    expect((await upload('/api/import/file', jamie, 'x.exe', 'application/x-msdownload', 'MZ....')).status).toBe(415);
    expect((await upload('/api/import/file', jamie, 'empty.txt', 'text/plain', '')).status).toBe(422);
    expect((await jamie.fetch('/api/import/file', { method: 'POST', ...(await multipart(new FormData())) })).status).toBe(400);
  });

  it('needs a session', async () => {
    const form = new FormData();
    form.append('file', new File([SOUP], 'soup.txt', { type: 'text/plain' }));
    expect((await anonRequest('/api/import/file', { method: 'POST', ...(await multipart(form)) })).status).toBe(401);
  });
});

describe('Web Share Target (POST /recipes/share-target)', () => {
  const share = (as: SignedIn | null, form: FormData, headers: Record<string, string> = {}) =>
    raw('/recipes/share-target', { method: 'POST', body: form, headers: { ...(as ? { cookie: as.cookie } : {}), ...headers } });

  it('parks the share and redirects to the import screen; /api/import/shared imports it once', async () => {
    const form = new FormData();
    form.append('files', new File([SOUP], 'soup.txt', { type: 'text/plain' }));
    const res = await share(jamie, form);
    expect(res.status).toBe(303);
    const loc = res.headers.get('location')!;
    const id = /\?inbox=([a-f0-9]{32})$/.exec(loc)?.[1];
    expect(loc).toMatch(/^\/recipes\/import\?inbox=/);
    expect(id).toBeTruthy();
    // another member can't take it
    expect((await morgan.post('/api/import/shared', { id })).status).toBe(410);
    const ok = await jamie.post('/api/import/shared', { id });
    expect(ok.status).toBe(201);
    expect((await jamie.json<Draft>(ok)).draft!.title).toBe("Grandma's lentil soup");
    expect((await jamie.post('/api/import/shared', { id })).status).toBe(410); // one time
  });

  it('shares a link and text', async () => {
    const form = new FormData();
    form.append('url', 'https://www.example-recipes.test/chili');
    const loc = (await share(jamie, form)).headers.get('location')!;
    const id = /inbox=([a-f0-9]{32})/.exec(loc)![1];
    const d = await jamie.json<Draft>(await jamie.post('/api/import/shared', { id }));
    expect(d.draft!.title).toBe('Weeknight Turkey Chili');
  });

  it('is behind the gate and refuses cross-site posts', async () => {
    const form = () => {
      const f = new FormData();
      f.append('text', SOUP);
      return f;
    };
    expect((await share(null, form())).status).toBe(401);
    expect((await share(jamie, form(), { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await share(jamie, form(), { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('import token and inbox', () => {
  const inbox = (token: string | null, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
    raw('/api/recipes/import/inbox', {
      method: 'POST',
      headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body instanceof FormData ? body : JSON.stringify(body),
    });

  it('creates a token shown once, then only status', async () => {
    expect(await jamie.json<ImportTokenStatus>(await jamie.get('/api/me/import-token'))).toMatchObject({ exists: false });
    const made = await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'));
    expect(made.token).toMatch(/^home\.[0-9a-f]{16}\.fdi_[a-f0-9]{64}$/);
    expect(made.inbox_url).toMatch(/\/api\/recipes\/import\/inbox$/);
    const status = await jamie.json<ImportTokenStatus & { token?: string }>(await jamie.get('/api/me/import-token'));
    expect(status.exists).toBe(true);
    expect(status.token).toBeUndefined();
  });

  it('a valid token queues a link, text or file; the app opens it as that member only', async () => {
    const { token } = await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'));
    const res = await inbox(token, { url: 'https://www.example-recipes.test/pancakes' });
    expect(res.status).toBe(201);
    const { open } = await jamie.json<{ open: string }>(res);
    expect(open).toMatch(/^http:\/\/localhost:5173\/recipes\/import\?inbox=[a-f0-9]{32}$/);
    const id = new URL(open).searchParams.get('inbox');
    expect((await morgan.post('/api/import/shared', { id })).status).toBe(410);
    const d = await jamie.json<Draft>(await jamie.post('/api/import/shared', { id }));
    expect(d.draft!.title).toBe('Fluffy Buttermilk Pancakes');
    expect(((await jamie.json<ImportTokenStatus>(await jamie.get('/api/me/import-token'))).last_used_at)).not.toBeNull();

    const form = new FormData();
    form.append('file', new File(['%PDF-1.4 fake'], 'soup.pdf', { type: 'application/pdf' }));
    const fres = await inbox(token, form, {});
    expect(fres.status).toBe(201);
    const fid = new URL((await jamie.json<{ open: string }>(fres)).open).searchParams.get('inbox');
    const pdf = await jamie.json<Draft>(await jamie.post('/api/import/shared', { id: fid }));
    expect(pdf.draft!.title).toBe("Grandma's lentil soup");
  });

  it('refuses a missing, wrong or malformed token, and an empty payload', async () => {
    expect((await inbox(null, { text: SOUP })).status).toBe(401);
    expect((await inbox('fdi_' + 'a'.repeat(64), { text: SOUP })).status).toBe(401);
    expect((await inbox('notatoken', { text: SOUP })).status).toBe(401);
    const { token } = await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'));
    expect((await inbox(token, {})).status).toBe(400);
  });

  it('a regenerated token replaces the old one; a revoked token stops working', async () => {
    const first = (await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'))).token;
    const second = (await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'))).token;
    expect((await inbox(first, { text: SOUP })).status).toBe(401);
    expect((await inbox(second, { text: SOUP })).status).toBe(201);
    expect((await jamie.del('/api/me/import-token')).status).toBe(200);
    expect((await inbox(second, { text: SOUP })).status).toBe(401);
    expect(await jamie.json<ImportTokenStatus>(await jamie.get('/api/me/import-token'))).toMatchObject({ exists: false });
  });

  it("one member's token never reaches another member's import", async () => {
    const mine = (await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'))).token;
    const id = new URL((await jamie.json<{ open: string }>(await inbox(mine, { text: SOUP }))).open).searchParams.get('inbox');
    expect((await morgan.post('/api/import/shared', { id })).status).toBe(410);
  });

  it('the sign-in redirect keeps the deep link and its query', async () => {
    const res = await anonRequest('/recipes/import?url=https%3A%2F%2Fa.test%2Fr&text=hi', { headers: { accept: 'text/html' } });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')!, ORIGIN).searchParams.get('next')).toBe('/recipes/import?url=https%3A%2F%2Fa.test%2Fr&text=hi');
  });
});

describe('import token and member changes', () => {
  // tessa is created here so the shared adults above keep their sessions
  const inbox = (token: string) =>
    raw('/api/recipes/import/inbox', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ text: SOUP }) });

  it('archiving a member deletes their token: the old token is refused, even after un-archiving', async () => {
    expect((await morgan.post('/api/household/members', { name: 'Tessa', color: '#7A5AF8', email: 'tessa@example.com' })).status).toBe(201);
    const tessa = await signedInRequest('tessa');
    const { token } = await tessa.json<ImportTokenCreated>(await tessa.post('/api/me/import-token'));
    expect((await inbox(token)).status).toBe(201);
    expect((await morgan.del('/api/household/members/tessa')).status).toBe(200);
    expect((await inbox(token)).status).toBe(401);
    // un-archive directly in D1 (there is no route for it): the token is gone, so it stays refused
    await env.DB.prepare('UPDATE members SET archived_at = NULL WHERE id = ?').bind('tessa').run();
    expect((await inbox(token)).status).toBe(401);
  });

  it('a kid session cannot create an import token', async () => {
    const nora = await kidSignedIn('nora');
    expect((await nora.post('/api/me/import-token')).status).toBe(403);
    expect(await nora.json<ImportTokenStatus>(await nora.get('/api/me/import-token'))).toMatchObject({ exists: false });
  });

  it('a token whose member became a kid is refused (the lookup needs an adult with an email)', async () => {
    const tessa = await signedInRequest('tessa');
    const { token } = await tessa.json<ImportTokenCreated>(await tessa.post('/api/me/import-token'));
    expect((await inbox(token)).status).toBe(201);
    // set directly in D1, so only the inbox lookup decides (the member PATCH would also delete the token)
    await env.DB.prepare('UPDATE members SET kid = 1, email = NULL WHERE id = ?').bind('tessa').run();
    expect((await inbox(token)).status).toBe(401);
  });
});

describe('Web Share Target: parked bytes live in the photo bucket, the metadata in KV', () => {
  it('a 5 MB file is parked in R2 under shares/<id>; KV keeps only the metadata; only its sharer takes it, once', async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024).fill(0x41);
    const form = new FormData();
    form.append('files', new File([bytes], 'big.jpg', { type: 'image/jpeg' }));
    const res = await raw('/recipes/share-target', { method: 'POST', body: form, headers: { cookie: jamie.cookie } });
    expect(res.status).toBe(303);
    const id = new URL(res.headers.get('location')!, ORIGIN).searchParams.get('inbox')!;
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(await env.PHOTOS.head(`shares/${id}`)).not.toBeNull();
    expect((await env.CACHE.get(`share:${id}`))!.length).toBeLessThan(2048);

    expect(await takeShare(env, id, 'morgan')).toBeNull();
    const taken = await takeShare(env, id, 'jamie');
    expect(taken!.file!.bytes.byteLength).toBe(bytes.byteLength);
    expect(await env.PHOTOS.head(`shares/${id}`)).toBeNull();
    expect(await env.CACHE.get(`share:${id}`)).toBeNull();
    expect(await takeShare(env, id, 'jamie')).toBeNull();
  });

  it('the nightly sweep takes parked bytes older than their ten minutes, and nothing newer', async () => {
    const id = await putShare(env, 'jamie', {
      title: 'Sweep me',
      text: 'soup',
      url: '',
      file: { name: 'a.txt', type: 'text/plain', bytes: new Uint8Array([1, 2, 3]) },
    });
    expect(await sweepShares(env.PHOTOS, Date.now())).toBe(0);
    expect(await env.PHOTOS.head(`shares/${id}`)).not.toBeNull();
    expect(await sweepShares(env.PHOTOS, Date.now() + 11 * 60_000)).toBeGreaterThanOrEqual(1);
    expect(await env.PHOTOS.head(`shares/${id}`)).toBeNull();
  });
});

describe('abuse rate limits', () => {
  it('rate limits Web Share Target per household', async () => {
    await fillCounter('share:household:home', hourlyCap(env, SHARE_PER_HOUSEHOLD_HOUR));
    const form = new FormData();
    form.append('text', SOUP);
    const res = await raw('/recipes/share-target', { method: 'POST', body: form, headers: { cookie: jamie.cookie } });
    expect(res.status).toBe(429);
  });

  it('rate limits the import inbox per household', async () => {
    const { token } = await jamie.json<ImportTokenCreated>(await jamie.post('/api/me/import-token'));
    await fillCounter('inbox:household:home', hourlyCap(env, INBOX_PER_HOUSEHOLD_HOUR));
    const res = await raw('/api/recipes/import/inbox', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: SOUP }),
    });
    expect(res.status).toBe(429);
  });

  it('rate limits recipe imports per household', async () => {
    await fillCounter('import:household:home', hourlyCap(env, IMPORT_PER_HOUSEHOLD_MIN));
    const res = await jamie.post('/api/import', { input: SOUP });
    expect(res.status).toBe(429);
  });
});
