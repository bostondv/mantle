// Local dev sign-in ("Sign in as Morgan") is the front's. It signs into the front's dev household, never into the household a cookie
// names (a browser keeps one cookie per host, not per port), and it exists only where the identity provider allows it: the mock in
// ENV=local. Production, staging and Google answer 404.
import { jsx } from 'hono/jsx';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/env.ts';
import { createFront, type FrontOptions } from '../src/front/app.ts';
import { MessagePage } from '../src/index.ts';
import { scopedCredential } from '../src/household/id.ts';
import { SingleDirectory } from '../src/tenancy.ts';
import { clearHousehold, loadExampleHousehold } from './household.ts';
import { env, frontFetch, HOME, PRODUCTION, requestFor, workerFetch } from './helpers.ts';

type Send = (request: Request) => Promise<Response>;

const post = (send: Send, body: unknown): Promise<Response> =>
  send(requestFor('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify(body) }));

/** The sign-in through the whole Worker (the test worker is the self-hosted entry, fixed to `home`). */
const devSignIn = (body: unknown): Promise<Response> => workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify(body) });

/** The front as the hosted entry runs it: no fixed household, dev sign-in into `devHousehold`. */
function hostedFetch(devHousehold: string | null, signUpOpen = false, signUpClosed?: FrontOptions['signUpClosed']): Send {
  const front = createFront({ fixedHousehold: null, devHousehold, signUpOpen, signUpClosed, directory: new SingleDirectory(async () => null), operatorSetup: true });
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  return async (request) => front.fetch(request, env as unknown as Env, ctx);
}

/** A session cookie for another local household, as the browser holds it after a visit to that household on another port. */
async function otherHouseholdCookie(): Promise<string> {
  return `session=${await scopedCredential('demo', 'a'.repeat(43), env.SESSION_KEY)}`;
}

beforeEach(loadExampleHousehold);

describe('local dev sign-in (the front, ENV=local with the mock identity)', () => {
  it('signs the member into the dev household, sets its session cookie, and answers where to go next', async () => {
    const res = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'morgan', next: '/meals' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, member_id: 'morgan', next: '/meals' });
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^session=${HOME}\\.`));
  });

  it('never sends the signed-in browser off the site', async () => {
    const res = await devSignIn({ member_id: 'morgan', next: 'https://elsewhere.example/' });
    expect(await res.json()).toMatchObject({ next: '/' });
  });

  it('ignores a cookie for another household: the sign-in still goes to the dev household', async () => {
    const headers = { cookie: await otherHouseholdCookie() };
    // the cookie names a household this server has not set up, so anything routed by it answers 503
    expect((await workerFetch('/api/household', { headers })).status).toBe(503);
    const res = await workerFetch('/api/auth/dev-signin', { method: 'POST', body: JSON.stringify({ member_id: 'morgan' }), headers });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^session=${HOME}\\.`));
  });

  it('offers the dev household\'s adults on the sign-in page, whatever cookie the browser holds', async () => {
    const page = await workerFetch('/signin', { headers: { cookie: await otherHouseholdCookie() } });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('data-dev-member="morgan"');
    expect(html).toContain('data-dev-member="jamie"');
    expect(html).not.toContain('data-dev-member="nora"'); // a kid does not sign in
  });

  it('refuses a kid, an unknown member and a missing member with 400', async () => {
    for (const body of [{ member_id: 'nora' }, { member_id: 'nobody' }, {}]) {
      expect((await devSignIn(body)).status).toBe(400);
    }
    expect(await (await devSignIn({ member_id: 'nora' })).json()).toMatchObject({ error: 'unknown_member' });
  });

  it('answers 503 and signs nobody in while the household is not set up', async () => {
    await clearHousehold();
    const res = await devSignIn({ member_id: 'morgan' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'household_not_set_up' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});

describe('dev sign-in is refused wherever it is not local', () => {
  it('production, staging and a Google identity answer 404 and show no dev buttons', async () => {
    const elsewhere: Partial<Env>[] = [
      PRODUCTION,
      { ...PRODUCTION, ENV: 'staging' },
      { IDENTITY_PROVIDER: 'google', GOOGLE_CLIENT_ID: 'client-123', GOOGLE_CLIENT_SECRET: 's' },
    ];
    for (const overrides of elsewhere) {
      const send = frontFetch(overrides);
      expect((await post(send, { member_id: 'morgan' })).status).toBe(404);
      const html = await (await send(requestFor('/signin'))).text();
      expect(html).not.toContain('data-dev-member');
    }
  });

  it('the hosted entry with no devHousehold has no dev sign-in either', async () => {
    expect((await post(hostedFetch(null), { member_id: 'morgan' })).status).toBe(404);
  });
});

describe('the hosted entry (no fixed household) signs into its dev household', () => {
  it('signs in and offers the members on the sign-in page', async () => {
    const send = hostedFetch(HOME);
    const res = await post(send, { member_id: 'morgan' });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^session=${HOME}\\.`));
    expect(await (await send(requestFor('/signin'))).text()).toContain('data-dev-member="morgan"');
  });

  it('redirects /signup to /signin and shows the closed sign-up message while sign-up is closed', async () => {
    const send = hostedFetch(HOME, false);
    const signup = await send(requestFor('/signup'));
    expect(signup.status).toBe(302);
    expect(signup.headers.get('location')).toBe('/signin');

    const html = await (await send(requestFor('/signin'))).text();
    const text = html.replace(/&#39;/g, "'");
    expect(text).toContain("Sign-up isn't available right now. Already have an account? Sign in.");
    expect(text).not.toContain('Private site. Only family members can sign in.');
  });

  it('answers /signup with the host page, query and all, while sign-up is closed', async () => {
    const send = hostedFetch(HOME, false, (c) => c.html(String(jsx(MessagePage, { title: 'Host page', body: c.req.query('ref') ?? '' }))));
    const signup = await send(requestFor('/signup?ref=friend'));
    expect(signup.status).toBe(200);
    const html = await signup.text();
    expect(html).toContain('<h1>Host page</h1><p>friend</p>');
    expect(html).toContain('href="/auth.css"');
  });

  it('serves the sign-up page, not the host page, while sign-up is open', async () => {
    const send = hostedFetch(HOME, true, (c) => c.text('Host page'));
    const signup = await send(requestFor('/signup'));
    expect(signup.status).toBe(200);
    expect(await signup.text()).toContain('Start your household');
  });

  it('hides both closed messages when sign-up is open', async () => {
    const send = hostedFetch(HOME, true);
    const html = await (await send(requestFor('/signin'))).text();
    const text = html.replace(/&#39;/g, "'");
    expect(text).not.toContain("Sign-up isn't available right now.");
    expect(text).not.toContain('Private site. Only family members can sign in.');
  });
});

describe('the self-hosted entry (fixed household) keeps the private site wording', () => {
  it('shows Private site on /signin when sign-up is closed', async () => {
    const html = await (await workerFetch('/signin')).text();
    expect(html).toContain('Private site. Only family members can sign in.');
    expect(html.replace(/&#39;/g, "'")).not.toContain("Sign-up isn't available right now.");
  });
});
