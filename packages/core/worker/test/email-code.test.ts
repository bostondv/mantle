import { beforeEach, describe, expect, it } from 'vitest';
import { PER_EMAIL_HOUR, PER_GLOBAL_HOUR, PER_IP_HOUR, RESEND_MS, reviewerCode } from '../src/front/email.ts';
import { hourlyCap } from '../src/lib/ratelimit.ts';
import { env, frontFetch, workerFetch } from './helpers.ts';
import { cookieOf, fillCounter, freshIp, jsonPost, lobbyExec, lobbyRows, mailFor, mailsTo, resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);

let n = 0;
/** An address no other test has used (the limits count per address). */
const fresh = (who: string) => `${who}${++n}@example.com`;

const EMAIL_SENT = { ok: true, expires_in: 600, resend_in: 45 };

const start = (email: string, opts: { cookie?: string; next?: string; ip?: string } = {}) =>
  jsonPost(
    '/api/auth/email/start',
    { email, ...(opts.next === undefined ? {} : { next: opts.next }) },
    { 'cf-connecting-ip': opts.ip ?? freshIp(), ...(opts.cookie ? { cookie: opts.cookie } : {}) },
  );

const verify = (code: string, cookie?: string) => jsonPost('/api/auth/email/verify', { code }, cookie ? { cookie } : {});

/** Lets the address's next code go out: the resend wait is 45 seconds, and the limits count hours, so the last code is moved back. */
const pastResendWait = (email: string) => lobbyExec('UPDATE email_codes SET created_at = created_at - ? WHERE email = ?', RESEND_MS + 1000, email);

const formPost = (path: string, fields: Record<string, string>) =>
  workerFetch(path, { method: 'POST', body: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });

const otherCode = (code: string) => (code === '000000' ? '111111' : '000000');

describe('the answer never says who an address belongs to', () => {
  it('a member, a stranger and a request held by a wait get the same answer; a code mail goes to each address', async () => {
    const member = 'morgan@example.com';
    const stranger = fresh('stranger');
    const a = await start(member);
    const b = await start(stranger);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await a.json()).toEqual(EMAIL_SENT);
    expect(await b.json()).toEqual(EMAIL_SENT);
    expect((await mailsTo(member)).length).toBe(1);
    expect((await mailsTo(stranger)).length).toBe(1);
  });

  it('a malformed address is the one answer that differs: 400, and no mail', async () => {
    const res = await start('not-an-address');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_email' });
    expect(await mailsTo('not-an-address')).toEqual([]);
  });

  it('a second request within 45 seconds is held: the same answer, and no second mail', async () => {
    const email = fresh('again');
    const first = await start(email);
    const second = await start(email);
    expect(await second.json()).toEqual(await first.json());
    expect((await mailsTo(email)).length).toBe(1);
    await pastResendWait(email);
    await start(email);
    expect((await mailsTo(email)).length).toBe(2);
  });

  it('the codes an hour for one address are capped: once its hour is full the next request is held with the same answer', async () => {
    const email = fresh('busy');
    expect((await start(email)).status).toBe(200);
    await fillCounter(`email:${email}`, hourlyCap(env, PER_EMAIL_HOUR));
    const held = await start(email);
    expect(held.status).toBe(200);
    expect(await held.json()).toEqual(EMAIL_SENT);
    expect((await mailsTo(email)).length).toBe(1);
  });

  it('the requests an hour from one network are capped: once its hour is full the next sends nothing and answers the same', async () => {
    const ip = freshIp();
    await fillCounter(`email-ip:${ip}`, hourlyCap(env, PER_IP_HOUR));
    const address = fresh('burst');
    const res = await start(address, { ip });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(EMAIL_SENT);
    expect((await mailsTo(address)).length).toBe(0);
  });

  it('the production caps are five codes an hour for one address, twenty requests an hour from one network, and two hundred emails an hour overall', () => {
    expect(PER_EMAIL_HOUR).toBe(5);
    expect(PER_IP_HOUR).toBe(20);
    expect(PER_GLOBAL_HOUR).toBe(200);
    expect(hourlyCap({ ENV: 'production' }, PER_EMAIL_HOUR)).toBe(5);
    expect(hourlyCap({ ENV: 'production' }, PER_IP_HOUR)).toBe(20);
    expect(hourlyCap({ ENV: 'production' }, PER_GLOBAL_HOUR)).toBe(200);
  });

  it('the global hourly email cap stops outgoing mail while answering the same', async () => {
    await fillCounter('email-global', hourlyCap(env, PER_GLOBAL_HOUR));
    const address = fresh('globalcap');
    const res = await start(address);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(EMAIL_SENT);
    expect((await mailsTo(address)).length).toBe(0);
  });

  it('keeps the next path asked for, and turns anything off-site into /', async () => {
    const member = 'morgan@example.com';
    const asked = await start(member, { next: '/calendar/week' });
    const browser = cookieOf(asked, 'signin')!;
    const { code } = await mailFor(member);
    expect(await (await verify(code, browser)).json()).toEqual({ ok: true, next: '/calendar/week' });

    await pastResendWait(member);
    const again = await start(member, { next: 'https://evil.example/x' });
    const second = cookieOf(again, 'signin')!;
    const { code: next } = await mailFor(member);
    expect(await (await verify(next, second)).json()).toEqual({ ok: true, next: '/' });
  });
});

describe('the code', () => {
  it('signs in from the browser that asked for it, and only a hash of the code is kept', async () => {
    const member = 'morgan@example.com';
    const browser = cookieOf(await start(member), 'signin')!;
    const { code } = await mailFor(member);
    const [row] = await lobbyRows<{ code_hash: string }>('SELECT code_hash FROM email_codes');
    expect(row!.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.code_hash).not.toBe(code);

    const res = await verify(code, browser);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, next: '/' });
    const session = cookieOf(res, 'session')!;
    expect(await (await workerFetch('/api/auth/me', { headers: { cookie: session } })).json()).toMatchObject({ kind: 'phone', member_id: 'morgan' });
  });

  it('a wrong code is 401 each time; after five wrong ones even the right code is refused: 429', async () => {
    const email = fresh('guess');
    const browser = cookieOf(await start(email), 'signin')!;
    const { code } = await mailFor(email);
    for (let i = 0; i < 5; i++) {
      const res = await verify(otherCode(code), browser);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'wrong_code' });
    }
    const sixth = await verify(code, browser);
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ error: 'too_many' });
    expect(sixth.headers.get('set-cookie') ?? '').not.toContain('session=');
  });

  it('a code is single use: the same code tried again is expired', async () => {
    const email = 'jamie@example.com';
    const browser = cookieOf(await start(email), 'signin')!;
    const { code } = await mailFor(email);
    expect((await verify(code, browser)).status).toBe(200);
    const again = await verify(code, browser);
    expect(again.status).toBe(410);
    expect(await again.json()).toEqual({ error: 'expired' });
  });

  it('a code is good for ten minutes: after that it is expired', async () => {
    const email = fresh('late');
    const browser = cookieOf(await start(email), 'signin')!;
    const { code } = await mailFor(email);
    await lobbyExec('UPDATE email_codes SET expires_at = ?', Date.now() - 1);
    const res = await verify(code, browser);
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: 'expired' });
  });

  it('a new code replaces the old one: the old code stops working', async () => {
    const email = 'jamie@example.com';
    const browser = cookieOf(await start(email), 'signin')!;
    const { code: first } = await mailFor(email);
    await pastResendWait(email);
    await start(email, { cookie: browser });
    const { code: second } = await mailFor(email);
    expect(second).not.toBe(first);
    expect((await verify(first, browser)).status).toBe(401);
    expect((await verify(second, browser)).status).toBe(200);
  });

  it('a code is bound to the browser that asked for it: another browser cannot use it', async () => {
    const email = fresh('bound');
    await start(email);
    const { code } = await mailFor(email);
    // a browser with no code of its own
    const none = await verify(code);
    expect(none.status).toBe(410);
    // a browser with a code of its own: the first browser's code does not match it
    const elsewhere = cookieOf(await start(fresh('elsewhere')), 'signin')!;
    expect((await verify(code, elsewhere)).status).toBe(401);
  });

  it('the code page sends a browser with no pending code back to sign-in, and shows the form once a code is asked for', async () => {
    const none = await workerFetch('/signin/code', { headers: { accept: 'text/html' } });
    expect(none.status).toBe(303);
    expect(none.headers.get('location')).toContain('error=expired');
    const browser = cookieOf(await start(fresh('page')), 'signin')!;
    const page = await workerFetch('/signin/code', { headers: { accept: 'text/html', cookie: browser } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('name="code"');
  });

  it('a stranger code verifies, and the stranger is refused: 403 not_allowed, no session', async () => {
    const email = fresh('visitor');
    const browser = cookieOf(await start(email), 'signin')!;
    const { code } = await mailFor(email);
    const res = await verify(code, browser);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'not_allowed' });
    expect(res.headers.get('set-cookie') ?? '').not.toContain('session=');
  });
});

describe('the one-tap link', () => {
  it('GET shows a confirm button and does not use the link; the POST signs in from any browser, once', async () => {
    const email = 'jamie@example.com';
    await start(email);
    const { token } = await mailFor(email);
    for (let i = 0; i < 2; i++) {
      const page = await workerFetch(`/signin/code?t=${token}`, { headers: { accept: 'text/html' } });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain(`value="${token}"`);
    }
    const res = await formPost('/signin/code', { t: token });
    expect([res.status, res.headers.get('location')]).toEqual([303, '/']);
    const session = cookieOf(res, 'session')!;
    expect(await (await workerFetch('/api/auth/me', { headers: { cookie: session } })).json()).toMatchObject({ kind: 'phone', member_id: 'jamie' });
    const again = await formPost('/signin/code', { t: token });
    expect(again.status).toBe(400);
    expect(await again.text()).toContain('already used');
  });

  it('a link for a stranger signs nobody in', async () => {
    const email = fresh('link-stranger');
    await start(email);
    const { token } = await mailFor(email);
    const res = await formPost('/signin/code', { t: token });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('error=not_allowed');
    expect(res.headers.get('set-cookie') ?? '').not.toContain('session=');
  });

  it('an expired link is refused on GET and on POST, and signs nobody in', async () => {
    const email = fresh('late-link');
    await start(email);
    const { token } = await mailFor(email);
    await lobbyExec('UPDATE email_codes SET expires_at = ?', Date.now() - 1);
    expect((await workerFetch(`/signin/code?t=${token}`, { headers: { accept: 'text/html' } })).status).toBe(400);
    const res = await formPost('/signin/code', { t: token });
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie') ?? '').not.toContain('session=');
  });
});

describe('the review account\'s fixed code', () => {
  it('applies only to the configured address, and only as six digits', () => {
    expect(reviewerCode('Review@Example.com:123456', 'review@example.com')).toBe('123456');
    expect(reviewerCode('review@example.com:123456', 'morgan@example.com')).toBeNull();
    for (const bad of [undefined, '', 'review@example.com', 'review@example.com:12345', 'review@example.com:abcdef', 'review@example.com:123456:x']) {
      expect(reviewerCode(bad, 'review@example.com'), String(bad)).toBeNull();
    }
  });

  it('signs that address in with the fixed code and mails nothing; a wrong code is still refused', async () => {
    const send = frontFetch({ REVIEWER_LOGIN: 'morgan@example.com:246810' });
    const post = (path: string, body: unknown, cookie?: string) =>
      send(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json', origin: 'http://localhost', 'cf-connecting-ip': freshIp(), ...(cookie ? { cookie } : {}) },
        }),
      );
    const res = await post('/api/auth/email/start', { email: 'morgan@example.com' });
    expect(await res.json()).toEqual(EMAIL_SENT);
    expect(await mailsTo('morgan@example.com')).toEqual([]);
    const cookie = cookieOf(res, 'signin')!;
    expect((await post('/api/auth/email/verify', { code: '000000' }, cookie)).status).not.toBe(200);
    expect((await post('/api/auth/email/verify', { code: '246810' }, cookie)).status).toBe(200);
  });
});
