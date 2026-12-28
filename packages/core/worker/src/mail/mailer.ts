// Sends the sign-in email. `MAILER` picks the sender: `none` (self-hosted default: the email option is hidden), `console`
// (local only: the messages are kept in the lobby for GET /api/test/mail) or `resend` (the Resend HTTP API). A fake is
// refused outside ENV=local, like the mock providers.
import type { HostEnv } from '../env.ts';
import type { LobbyRpc } from '../lobby/rpc.ts';
import type { RenderedMail } from './templates.ts';

export interface MailMessage extends RenderedMail {
  to: string;
  replyTo?: string;
  /** Extra headers on the email itself, e.g. List-Unsubscribe and List-Unsubscribe-Post. */
  headers?: Record<string, string>;
  /** The same key on a retried send keeps it from arriving twice (Resend: up to 256 characters, kept for 24 hours). */
  idempotencyKey?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** A send that failed: the provider's status, never its body (the body can carry the address and the code). */
export class MailError extends Error {
  constructor(readonly status: number) {
    super(`mail provider answered ${status}`);
    this.name = 'MailError';
  }
}

/** A line break in a reply-to or a header could start a header of its own. The error never repeats the value. */
function refuseLineBreaks({ replyTo, headers }: MailMessage): void {
  const values = [replyTo ?? '', ...Object.entries(headers ?? {}).flat()];
  if (values.some((v) => /[\r\n]/.test(v))) throw new Error('mail reply-to or header has a line break');
}

/** Local development: the message is kept (the last 20) for the local test route. Nothing leaves the machine. */
export class ConsoleMailer implements Mailer {
  constructor(private readonly lobby: Pick<LobbyRpc, 'mailPut'>) {}

  async send(message: MailMessage): Promise<void> {
    refuseLineBreaks(message);
    const { to, subject, text, html, replyTo, headers } = message;
    await this.lobby.mailPut({ to, subject, text, html, replyTo, headers }, Date.now());
  }
}

export const RESEND_URL = 'https://api.resend.com/emails';

/** Sends through the Resend HTTP API with a plain fetch (no SDK: the bundle stays small). */
export class HttpMailer implements Mailer {
  constructor(
    private readonly cfg: { apiKey: string; from: string; fetch?: typeof fetch },
  ) {}

  async send(message: MailMessage): Promise<void> {
    refuseLineBreaks(message);
    const { to, subject, text, html, replyTo, headers, idempotencyKey } = message;
    const doFetch = this.cfg.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    const res = await doFetch(RESEND_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.cfg.apiKey}`,
        'content-type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      // JSON.stringify leaves out what is undefined
      body: JSON.stringify({ from: this.cfg.from, to: [to], subject, text, html, reply_to: replyTo, headers }),
    });
    if (!res.ok) throw new MailError(res.status);
  }
}

/**
 * Which sender this Worker is set up for: the MAILER var, else console in local dev and none everywhere else. `resend` without
 * its API key (a secret) or its from address is none: the email option stays hidden until both exist, instead of failing.
 */
export function mailKind(env: Pick<HostEnv, 'ENV' | 'MAILER' | 'EMAIL_API_KEY' | 'EMAIL_FROM'>): 'none' | 'console' | 'resend' {
  const kind = env.MAILER ?? (env.ENV === 'local' ? 'console' : 'none');
  if (kind === 'resend' && (!env.EMAIL_API_KEY || !env.EMAIL_FROM)) return 'none';
  return kind;
}

/** The mailer this Worker is configured for, or null when email sign-in is off (MAILER=none). */
export function mailerFor(env: Pick<HostEnv, 'ENV' | 'MAILER' | 'EMAIL_API_KEY' | 'EMAIL_FROM'>, lobby: Pick<LobbyRpc, 'mailPut'>): Mailer | null {
  const kind = mailKind(env);
  if (kind === 'none') return null;
  if (kind === 'console') {
    if (env.ENV !== 'local') throw new Error('MAILER=console is refused outside ENV=local');
    return new ConsoleMailer(lobby);
  }
  return new HttpMailer({ apiKey: env.EMAIL_API_KEY!, from: env.EMAIL_FROM! });
}
