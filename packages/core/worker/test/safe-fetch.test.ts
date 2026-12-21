import { describe, expect, it } from 'vitest';
import { SafeFetchError, checkAddress, localMockOf, safeFetchText, type SafeFetchCode } from '../src/lib/safe-fetch.ts';

/** The code a refused address throws, or null when it is accepted. */
function refusal(raw: string, ownHost?: string): SafeFetchCode | null {
  try {
    checkAddress(raw, ownHost);
    return null;
  } catch (err) {
    if (err instanceof SafeFetchError) return err.code;
    throw err;
  }
}

/** A fake transport: each request is answered by `answer`, and every URL asked for is recorded. */
function transport(answer: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const asked: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    asked.push(url.href);
    return answer(url, init);
  }) as typeof fetch;
  return { fetchImpl, asked };
}

const PUBLIC = async () => ['93.184.216.34'];
const FEED = 'https://feeds.example.com/family.ics';

describe('checkAddress refuses every form of a private or non-https address', () => {
  it.each([
    ['https://127.0.0.1/cal.ics', 'private_address'],
    ['https://2130706433/cal.ics', 'private_address'], // decimal 127.0.0.1
    ['https://0x7f000001/cal.ics', 'private_address'], // hex 127.0.0.1
    ['https://0177.0.0.1/cal.ics', 'private_address'], // octal 127.0.0.1
    ['https://10.1.2.3/cal.ics', 'private_address'],
    ['https://169.254.169.254/latest/meta-data', 'private_address'],
    ['https://100.64.0.9/cal.ics', 'private_address'], // carrier-grade NAT
    ['https://224.0.0.1/cal.ics', 'private_address'], // multicast
    ['https://[::1]/cal.ics', 'private_address'],
    ['https://[::ffff:127.0.0.1]/cal.ics', 'private_address'], // IPv4-mapped
    ['https://[::ffff:7f00:1]/cal.ics', 'private_address'],
    ['https://[fc00::1]/cal.ics', 'private_address'], // unique local
    ['https://[fe80::1]/cal.ics', 'private_address'], // link local
    ['https://localhost/cal.ics', 'host'],
    ['https://localhost./cal.ics', 'host'],
    ['https://printer.local/cal.ics', 'host'],
    ['https://db.internal/cal.ics', 'host'],
    ['https://intranet/cal.ics', 'host'], // a single label
    ['http://feeds.example.com/cal.ics', 'scheme'],
    ['ftp://feeds.example.com/cal.ics', 'scheme'],
    ['https://user:secret@feeds.example.com/cal.ics', 'credentials'],
    ['https://feeds.example.com:8443/cal.ics', 'port'],
    ['not a url', 'invalid_url'],
  ])('%s', (raw, code) => {
    expect(refusal(raw)).toBe(code);
  });

  it('accepts a public name, a public address and the default port', () => {
    expect(refusal(FEED)).toBeNull();
    expect(refusal('https://93.184.216.34/family.ics')).toBeNull();
    expect(refusal('https://feeds.example.com:443/family.ics')).toBeNull();
  });

  it('refuses the app itself', () => {
    expect(refusal('https://family.example.com/x.ics', 'family.example.com')).toBe('host');
  });
});

describe('safeFetchText reads a feed only through public hops', () => {
  it('reads a public feed', async () => {
    const { fetchImpl } = transport(() => new Response('BEGIN:VCALENDAR', { status: 200, headers: { etag: '"v1"' } }));
    const res = await safeFetchText(FEED, { fetchImpl, resolve: PUBLIC });
    expect(res.status).toBe(200);
    expect(res.body).toBe('BEGIN:VCALENDAR');
    expect(res.etag).toBe('"v1"');
  });

  it('refuses a redirect to the metadata address without asking for it', async () => {
    const { fetchImpl, asked } = transport(() => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC })).rejects.toMatchObject({ code: 'private_address' });
    expect(asked.some((u) => u.includes('169.254.169.254'))).toBe(false);
  });

  it('refuses a redirect to a plain http address', async () => {
    const { fetchImpl } = transport(() => new Response(null, { status: 301, headers: { location: 'http://feeds.example.com/x.ics' } }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC })).rejects.toMatchObject({ code: 'scheme' });
  });

  it('refuses a redirect back to the app', async () => {
    const { fetchImpl } = transport(() => new Response(null, { status: 302, headers: { location: 'https://family.example.com/' } }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC, ownHost: 'family.example.com' })).rejects.toMatchObject({ code: 'host' });
  });

  it('follows a redirect to another public host, checking it too', async () => {
    const { fetchImpl, asked } = transport((url) =>
      url.hostname === 'feeds.example.com'
        ? new Response(null, { status: 307, headers: { location: 'https://cdn.example.net/family.ics' } })
        : new Response('BEGIN:VCALENDAR', { status: 200 }),
    );
    const res = await safeFetchText(FEED, { fetchImpl, resolve: PUBLIC });
    expect(res.url).toBe('https://cdn.example.net/family.ics');
    expect(asked).toEqual([FEED, 'https://cdn.example.net/family.ics']);
  });

  it('stops after the redirect limit', async () => {
    const { fetchImpl } = transport(() => new Response(null, { status: 302, headers: { location: FEED } }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC, maxRedirects: 4 })).rejects.toMatchObject({ code: 'redirects' });
  });

  it('refuses a name whose address is private, before asking for anything', async () => {
    const { fetchImpl, asked } = transport(() => new Response('BEGIN:VCALENDAR', { status: 200 }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: async () => ['10.0.0.1'] })).rejects.toMatchObject({ code: 'private_address' });
    expect(asked).toEqual([]);
  });

  it('refuses a name with one private address among public ones', async () => {
    const { fetchImpl, asked } = transport(() => new Response('BEGIN:VCALENDAR', { status: 200 }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: async () => ['93.184.216.34', '10.0.0.1'] })).rejects.toMatchObject({
      code: 'private_address',
    });
    expect(asked).toEqual([]);
  });

  it('resolves through DNS over HTTPS and refuses a name answered with a private address', async () => {
    const { fetchImpl, asked } = transport((url) => {
      if (url.hostname === 'cloudflare-dns.com') {
        const type = url.searchParams.get('type');
        const answer = type === 'A' ? [{ type: 1, data: '10.0.0.1' }] : [];
        return Response.json({ Status: 0, Answer: answer });
      }
      return new Response('BEGIN:VCALENDAR', { status: 200 });
    });
    await expect(safeFetchText(FEED, { fetchImpl })).rejects.toMatchObject({ code: 'private_address' });
    expect(asked.some((u) => u.startsWith('https://feeds.example.com'))).toBe(false);
  });

  it('fails as dns when the name has no address', async () => {
    const { fetchImpl } = transport((url) => (url.hostname === 'cloudflare-dns.com' ? Response.json({ Status: 3 }) : new Response('x')));
    await expect(safeFetchText(FEED, { fetchImpl })).rejects.toMatchObject({ code: 'dns' });
  });

  it('caps the body', async () => {
    const { fetchImpl } = transport(() => new Response('x'.repeat(100), { status: 200 }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC, maxBytes: 10 })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('refuses a body declared larger than the cap before reading it', async () => {
    const { fetchImpl } = transport(() => new Response('small', { status: 200, headers: { 'content-length': '999999' } }));
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC, maxBytes: 100 })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('stops a request that takes too long', async () => {
    const { fetchImpl } = transport(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC, timeoutMs: 20 })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('reports a failed transport as unreachable, not as a crash', async () => {
    const { fetchImpl } = transport(() => {
      throw new TypeError('connection reset');
    });
    await expect(safeFetchText(FEED, { fetchImpl, resolve: PUBLIC })).rejects.toMatchObject({ code: 'network' });
  });

  it('answers 304 with no body, for the conditional refresh', async () => {
    const { fetchImpl } = transport(() => new Response(null, { status: 304 }));
    const res = await safeFetchText(FEED, { fetchImpl, resolve: PUBLIC, headers: { 'if-none-match': '"v1"' } });
    expect(res).toMatchObject({ status: 304, body: '' });
  });
});

describe('SafeFetchError carries a code, never the address', () => {
  it('names the reason only', () => {
    const err = new SafeFetchError('private_address');
    expect(err.code).toBe('private_address');
    expect(err.message).toBe('private_address');
    expect(err.message).not.toContain('example');
  });
});

describe('the local mock (ENV=local only)', () => {
  const path = '/api/test/ics/';
  const code = (fn: () => unknown): SafeFetchCode | null => {
    try {
      fn();
      return null;
    } catch (err) {
      if (err instanceof SafeFetchError) return err.code;
      throw err;
    }
  };

  it('is the fixture path in ENV=local only', () => {
    expect(localMockOf({ ENV: 'local' })).toBe(path);
    expect(localMockOf({ ENV: 'production' })).toBeUndefined();
    expect(localMockOf({ ENV: 'staging' })).toBeUndefined();
    expect(localMockOf({})).toBeUndefined();
  });

  it('lets a loopback address under the path through on any port, and nothing else', () => {
    expect(checkAddress(`http://localhost:5199${path}school.ics`, 'localhost', path).href).toBe(`http://localhost:5199${path}school.ics`);
    expect(checkAddress(`http://127.0.0.1:5180${path}school.ics`, 'localhost', path).port).toBe('5180');
    expect(code(() => checkAddress('http://localhost:5173/api/operator/migrate', 'localhost', path))).toBe('scheme');
    expect(code(() => checkAddress(`http://93.184.216.34${path}school.ics`, undefined, path))).toBe('scheme');
    expect(code(() => checkAddress(`http://10.0.0.1${path}school.ics`, undefined, path))).toBe('scheme');
    expect(code(() => checkAddress(`https://10.0.0.1${path}school.ics`, undefined, path))).toBe('private_address');
  });

  it('answers a fixture in process on any loopback port: no request leaves the process and no name is resolved', async () => {
    let requests = 0;
    let resolved = false;
    const fetchImpl = (async () => {
      requests += 1;
      return new Response('', { status: 500 });
    }) as typeof fetch;
    const resolve = async () => {
      resolved = true;
      return ['127.0.0.1'];
    };
    for (const origin of ['http://localhost:5173', 'http://localhost:5199', 'http://127.0.0.1:5180', 'http://[::1]:5196']) {
      const res = await safeFetchText(`${origin}${path}school.ics`, { localMock: path, ownHost: 'localhost', fetchImpl, resolve });
      expect(res.status).toBe(200);
      expect(res.body).toContain('BEGIN:VCALENDAR');
    }
    expect({ requests, resolved }).toEqual({ requests: 0, resolved: false });
  });

  it('answers a name the fixtures do not have with 404, and a fixture over the size cap with too_large', async () => {
    const res = await safeFetchText(`http://localhost:5199${path}missing.ics`, { localMock: path });
    expect(res.status).toBe(404);
    await expect(safeFetchText(`http://localhost:5199${path}school.ics`, { localMock: path, maxBytes: 10 })).rejects.toMatchObject({
      code: 'too_large',
    });
  });

  it('still refuses a private name in production, where there is no mock', async () => {
    await expect(
      safeFetchText('https://feeds.example.net/school.ics', { fetchImpl: (async () => new Response('')) as typeof fetch, resolve: async () => ['10.0.0.5'] }),
    ).rejects.toMatchObject({ code: 'private_address' });
  });
});
