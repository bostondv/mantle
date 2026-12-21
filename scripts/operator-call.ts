// The part the operator scripts share: which Worker they call, and the call itself. The routes are routes/operator.ts; the
// token is the Worker's OPERATOR_TOKEN secret, read here from this machine's environment and never printed.

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/i;

export interface OriginArgs {
  /** --origin: the Worker's origin. Default: this machine's dev server (PORT, 5173). */
  origin?: string;
  /** --yes-remote: allows an origin that is not this machine. Without it a live site is refused. */
  yesRemote: boolean;
}

/** The origin to call, checked: a non-localhost origin needs --yes-remote, so a link or an import never reaches a live site by accident. */
export function originFrom(args: OriginArgs, port = process.env.PORT ?? '5173'): string {
  const raw = args.origin ?? `http://localhost:${port}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`--origin is not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`--origin must be http or https: ${raw}`);
  if (!LOCAL_HOST.test(url.hostname) && !args.yesRemote) {
    throw new Error(`${url.origin} is not this machine. Pass --yes-remote to call it.`);
  }
  return url.origin;
}

export function operatorToken(): string {
  const token = process.env.OPERATOR_TOKEN;
  if (!token) throw new Error('OPERATOR_TOKEN is not set: give the same value the Worker holds as its OPERATOR_TOKEN secret.');
  return token;
}

/** POSTs JSON to an operator route with the Bearer token. Returns the status and the parsed answer (never the token). */
export async function operatorPost(origin: string, token: string, route: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(new URL(route, origin), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}
