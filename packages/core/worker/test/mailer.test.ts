import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESEND_MS } from '../src/front/email.ts';
import { ConsoleMailer, HttpMailer, MailError, mailerFor, mailKind, RESEND_URL } from '../src/mail/mailer.ts';
import { lobbyOf } from '../src/lobby/rpc.ts';
import { mailShell, signInEmail } from '../src/mail/templates.ts';
import { env, frontFetch, requestFor } from './helpers.ts';
import { resetAuthTables } from './auth-util.ts';

beforeEach(resetAuthTables);
afterEach(() => vi.restoreAllMocks());

describe('HttpMailer (the Resend HTTP API)', () => {
  it('posts the message with the key, the sender, the recipient, and the text and HTML of the message', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const mailer = new HttpMailer({ apiKey: 're_test_key', from: 'Mantle <noreply@example.com>', fetch: fake });
    await mailer.send({ to: 'morgan@example.com', subject: 'Hi', text: 'Code 123456', html: '<p>123456</p>' });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RESEND_URL);
    expect(calls[0]!.init.method).toBe('POST');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer re_test_key');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      from: 'Mantle <noreply@example.com>',
      to: ['morgan@example.com'],
      subject: 'Hi',
      text: 'Code 123456',
      html: '<p>123456</p>',
    });
  });

  it('a refused send throws a MailError with the provider status only: the body, which can carry the code, is not kept', async () => {
    const fake = (async () => new Response('rejected: code 123456 for morgan@example.com', { status: 422 })) as typeof fetch;
    const mailer = new HttpMailer({ apiKey: 'k', from: 'f@example.com', fetch: fake });
    const err = await mailer.send({ to: 'morgan@example.com', subject: 's', text: 't', html: 'h' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).status).toBe(422);
    expect((err as Error).message).not.toMatch(/123456|morgan@example\.com/);
  });
});

describe('reply-to, extra headers and the idempotency key', () => {
  const base = { to: 'morgan@example.com', subject: 's', text: 't', html: 'h' };
  const headers = { 'List-Unsubscribe': '<https://family.example/stop>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };

  function recording() {
    const calls: RequestInit[] = [];
    const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init!);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    return { calls, mailer: new HttpMailer({ apiKey: 'k', from: 'f@example.com', fetch: fake }) };
  }

  it('HttpMailer sends them as reply_to, headers and Idempotency-Key', async () => {
    const { calls, mailer } = recording();
    await mailer.send({ ...base, replyTo: 'help@example.com', headers, idempotencyKey: 'notice/1' });
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      from: 'f@example.com', to: ['morgan@example.com'], subject: 's', text: 't', html: 'h', reply_to: 'help@example.com', headers,
    });
    expect(new Headers(calls[0]!.headers).get('idempotency-key')).toBe('notice/1');
  });

  it('HttpMailer adds nothing to the request when they are absent', async () => {
    const { calls, mailer } = recording();
    await mailer.send(base);
    expect(calls[0]!.body).toBe(JSON.stringify({ from: 'f@example.com', to: ['morgan@example.com'], subject: 's', text: 't', html: 'h' }));
    expect(calls[0]!.headers).toEqual({ authorization: 'Bearer k', 'content-type': 'application/json' });
  });

  it('ConsoleMailer keeps reply-to and headers for GET /api/test/mail, and null without them', async () => {
    const mailer = new ConsoleMailer(lobbyOf(env));
    await mailer.send(base);
    await mailer.send({ ...base, replyTo: 'help@example.com', headers });
    const res = await frontFetch({})(requestFor('/api/test/mail'));
    const { messages } = (await res.json()) as { messages: unknown[] };
    expect(messages[0]).toMatchObject({ reply_to: 'help@example.com', headers });
    expect(messages[1]).toMatchObject({ reply_to: null, headers: null });
  });

  it.each([
    ['reply-to with LF', { replyTo: 'help@example.com\nBcc: x@example.com' }],
    ['reply-to with CR', { replyTo: 'help@example.com\r' }],
    ['header name', { headers: { 'X-A\r\nBcc': 'v' } }],
    ['header value', { headers: { 'X-A': 'v\nBcc: x@example.com' } }],
  ])('both mailers refuse a line break in a %s, and send nothing', async (_name, extra) => {
    const { calls, mailer } = recording();
    const mailPut = vi.fn(async () => {});
    for (const sender of [mailer, new ConsoleMailer({ mailPut })]) {
      await expect(sender.send({ ...base, ...extra })).rejects.toThrow(/line break/);
    }
    expect(calls).toHaveLength(0);
    expect(mailPut).not.toHaveBeenCalled();
  });
});

describe('ConsoleMailer (local development)', () => {
  it('keeps the last 20 messages in the lobby, newest first', async () => {
    const lobby = lobbyOf(env);
    const mailer = new ConsoleMailer(lobby);
    for (let i = 1; i <= 22; i++) await mailer.send({ to: `keep${i}@example.com`, subject: 's', text: `t${i}`, html: 'h' });
    const rows = await lobby.mailList();
    expect(rows).toHaveLength(20);
    expect(rows[0]!.to_address).toBe('keep22@example.com');
    expect(rows.at(-1)!.to_address).toBe('keep3@example.com');
  });
});

describe('choosing the mailer', () => {
  it('local development captures mail; anywhere else sends none unless MAILER says otherwise', () => {
    expect(mailKind({ ENV: 'local' })).toBe('console');
    expect(mailKind({ ENV: 'production' })).toBe('none');
    expect(mailKind({ ENV: 'production', MAILER: 'resend', EMAIL_API_KEY: 're_x', EMAIL_FROM: 'Mantle <a@example.com>' })).toBe('resend');
    // the API key is a secret set after the vars: until it exists the email option is hidden, not a failure
    expect(mailKind({ ENV: 'production', MAILER: 'resend', EMAIL_FROM: 'Mantle <a@example.com>' })).toBe('none');
    expect(mailKind({ ENV: 'production', MAILER: 'resend', EMAIL_API_KEY: 're_x' })).toBe('none');
    expect(mailKind({ ENV: 'local', MAILER: 'none' })).toBe('none');
    expect(mailerFor({ ENV: 'production' }, lobbyOf(env))).toBeNull();
  });

  it('refuses the console mailer outside local; resend without its key or sender is off (no mailer), not a failure', () => {
    expect(() => mailerFor({ ENV: 'production', MAILER: 'console' }, lobbyOf(env))).toThrow(/refused outside ENV=local/);
    expect(mailerFor({ ENV: 'production', MAILER: 'resend' }, lobbyOf(env))).toBeNull();
    const sender = mailerFor({ ENV: 'production', MAILER: 'resend', EMAIL_API_KEY: 'k', EMAIL_FROM: 'f@example.com' }, lobbyOf(env));
    expect(sender).toBeInstanceOf(HttpMailer);
  });

  it('the sign-in email carries the code, the link and its ten minutes, under the sign-in subject', () => {
    const mail = signInEmail({ code: '123456', link: 'https://family.example/signin/code?t=abc', minutes: 10 });
    expect(mail.subject).toBe('Your Mantle sign-in code');
    expect(mail.text).toContain('Your Mantle sign-in code is 123456.');
    expect(mail.text).toContain('https://family.example/signin/code?t=abc');
    expect(mail.text).toContain('10 minutes');
    expect(mail.html).toContain('123456');
    expect(mail.html).not.toContain('<script');
  });
});

describe('the sign-in email and the shared shell', () => {
  it('the sign-in email is byte for byte what it was', () => {
    const mail = signInEmail({ code: '123456', link: 'https://family.example/signin/code?t=abc&n=1', minutes: 10 });
    expect(mail).toEqual({
      subject: 'Your Mantle sign-in code',
      text: [
        'Your Mantle sign-in code is 123456.',
        '',
        'It works for 10 minutes and only once. Type it in the browser where you asked for it.',
        'Or open this link to sign in on any device:',
        'https://family.example/signin/code?t=abc&n=1',
        '',
        'If you did not ask for this, you can ignore this email. Nothing happens unless the code is used.',
        '',
        'Mantle',
      ].join('\n'),
      html: `<!doctype html><html lang="en"><body style="margin:0;background:#F5F1E8;font-family:Helvetica,Arial,sans-serif;color:#1E1B18">
<div style="max-width:480px;margin:0 auto;padding:32px 24px">
<p style="font-family:Georgia,serif;font-size:24px;margin:0 0 24px">Mantle</p>
<p style="font-size:16px;line-height:1.5;margin:0 0 16px">Your sign-in code is</p>
<p style="font-size:32px;font-weight:600;letter-spacing:4px;margin:0 0 16px">123456</p>
<p style="font-size:15px;line-height:1.5;margin:0 0 24px">It works for 10 minutes and only once. Type it in the browser where you asked for it.</p>
<p style="margin:0 0 32px"><a href="https://family.example/signin/code?t=abc&#38;n=1" style="display:inline-block;background:#AB4929;color:#FAF8F3;text-decoration:none;padding:12px 20px;border-radius:999px;font-size:16px">Sign in to Mantle</a></p>
<p style="font-size:13px;line-height:1.5;color:#635B51;margin:0">If you did not ask for this, you can ignore this email. Nothing happens unless the code is used.</p>
</div></body></html>`,
    });
  });

  it('the shell escapes the button, and leaves it out when there is none', () => {
    const withButton = mailShell({ body: '<p>Hello</p>', button: { href: 'https://family.example/?a=1&b="2"', label: '<Open>' }, smallPrint: 'Why you got this' });
    expect(withButton).toContain('href="https://family.example/?a=1&#38;b=&#34;2&#34;"');
    expect(withButton).toContain('&#60;Open&#62;</a>');
    const plain = mailShell({ body: '<p>Hello</p>', smallPrint: '<a href="https://family.example/stop">Unsubscribe</a>' });
    expect(plain).toContain('<p>Hello</p>\n<p style="font-size:13px');
    expect(plain).toContain('<a href="https://family.example/stop">Unsubscribe</a></p>');
    expect(plain).not.toContain('border-radius');
  });
});

describe('the local mail route and a failed send', () => {
  it('GET /api/test/mail is a 404 outside ENV=local', async () => {
    const res = await frontFetch({ ENV: 'production' })(requestFor('/api/test/mail'));
    expect(res.status).toBe(404);
  });

  it('a send the provider refuses keeps the same answer to the browser, and the provider is called for the address', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('unavailable', { status: 503 }));
    const front = frontFetch({ MAILER: 'resend', EMAIL_API_KEY: 'k', EMAIL_FROM: 'f@example.com' });
    const res = await front(requestFor('/api/auth/email/start', { method: 'POST', body: JSON.stringify({ email: 'morgan@example.com' }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, expires_in: 600, resend_in: RESEND_MS / 1000 });
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0]!;
    expect(String(url)).toBe(RESEND_URL);
    expect(JSON.parse(String((init as RequestInit).body)).to).toEqual(['morgan@example.com']);
  });
});
