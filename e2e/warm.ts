/**
 * Warm a freshly started local server before any test or timing. The Vite/workerd stack answers its first requests
 * slowly and sometimes with a 5xx ("fetch failed") while workerd and the module graph start; a spec that happens to
 * be first used to eat that. This polls until the Worker really answers (not just the static shell), signs in,
 * and fetches the main API routes and pages a few times so isolates, D1 and module graphs are hot.
 * Used by both global setups (functional e2e and the quality harness).
 */
export async function warmServer(base: string, opts: { rounds?: number; signIn?: boolean } = {}): Promise<void> {
  const get = async (path: string, init?: RequestInit): Promise<Response | null> => {
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(base + path, init);
        if (r.status < 500) return r;
      } catch {
        /* server still starting */
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return null;
  };
  // the Worker itself: an unauthenticated /api/auth/me answers 401 once workerd is serving
  const ready = await get('/api/auth/me');
  if (!ready) throw new Error(`warm-up: the Worker at ${base} never answered /api/auth/me without a 5xx`);
  await get('/signin');
  const res = opts.signIn === false ? null : await get('/api/auth/dev-signin', {
    method: 'POST',
    headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ member_id: 'morgan' }),
  });
  const cookie = (res?.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const headers = { cookie, accept: 'application/json' };
  const paths = ['/', '/api/auth/me', '/api/clock', '/api/today', '/api/household', '/api/lists', '/api/lists/groceries', '/api/recipes', '/api/meals', '/api/calendar/events?from=2026-10-12&to=2026-10-18', '/calendar/week', '/lists', '/meals', '/recipes'];
  for (let round = 0; round < (opts.rounds ?? 2); round++) await Promise.all(paths.map((p) => get(p, { headers })));
}
