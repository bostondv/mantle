// The fetch wrapper's error answers (api.ts): a plan refusal reaches the product's answer with the Worker's body (402 plan_limit to
// onLimit, 402 plan_required to onPlanRequired), and every error keeps its code, its message and its body for the caller.
// Run with: npx tsx --test packages/core/web/test/api.test.ts
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  location: { pathname: '/', search: '', origin: 'http://localhost', href: 'http://localhost/' },
});

const { api, ApiError } = await import('../src/api.ts');
const ext = await import('../src/extensions.ts');

const realFetch = globalThis.fetch;
/** Answers the next request with this status and body (a string is sent as text, anything else as JSON). */
function answer(status: number, body: unknown) {
  globalThis.fetch = (async () =>
    typeof body === 'string' ? new Response(body, { status }) : new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  ext.registerExtensions({}, { routes: [], sheets: [], settingsSections: [] });
});

describe('api errors', () => {
  it('a plan refusal (402 plan_limit) reaches onLimit with the body the Worker sent, and the write still fails', async () => {
    const seen: unknown[] = [];
    ext.registerExtensions({ onLimit: (r) => void seen.push(r) }, { routes: [], sheets: [], settingsSections: [] });
    const body = { error: 'plan_limit', limit: 'ai_imports_per_month', plan: 'trial', max: 200 };
    answer(402, body);
    const err = await api.post('/api/recipes/import', { url: 'https://example.com' }).catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.status, 402);
    assert.equal(err.code, 'plan_limit');
    assert.deepEqual(err.detail, body);
    assert.deepEqual(seen, [body]);
  });

  it('a feature the plan does not have is a plan refusal too', async () => {
    const seen: unknown[] = [];
    ext.registerExtensions({ onLimit: (r) => void seen.push(r) }, { routes: [], sheets: [], settingsSections: [] });
    answer(402, { error: 'plan_limit', feature: 'google_backup', plan: 'plus' });
    await assert.rejects(api.post('/api/google/backup'), (e: unknown) => e instanceof ApiError && e.code === 'plan_limit');
    assert.deepEqual(seen, [{ error: 'plan_limit', feature: 'google_backup', plan: 'plus' }]);
  });

  it('a write on a household whose plan has ended (402 plan_required) reaches onPlanRequired, not onLimit, and still fails', async () => {
    const limits: unknown[] = [];
    const ended: unknown[] = [];
    ext.registerExtensions(
      { onLimit: (r) => void limits.push(r), onPlanRequired: (r) => void ended.push(r) },
      { routes: [], sheets: [], settingsSections: [] },
    );
    const body = { error: 'plan_required', plan: 'none' };
    answer(402, body);
    const err = await api.post('/api/lists', { title: 'Groceries' }).catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.status, 402);
    assert.equal(err.code, 'plan_required');
    assert.deepEqual(err.detail, body);
    assert.deepEqual(ended, [body]);
    assert.deepEqual(limits, []);
  });

  it('a plan that has ended with no product answer is still an error the caller gets (the core toast says so)', async () => {
    ext.registerExtensions({}, { routes: [], sheets: [], settingsSections: [] });
    answer(402, { error: 'plan_required', plan: 'none' });
    await assert.rejects(api.post('/api/lists', { title: 'Groceries' }), (e: unknown) => e instanceof ApiError && e.code === 'plan_required');
  });

  it('a 402 with another code is not a plan refusal: onLimit is not called', async () => {
    const seen: unknown[] = [];
    ext.registerExtensions({ onLimit: (r) => void seen.push(r) }, { routes: [], sheets: [], settingsSections: [] });
    answer(402, { error: 'payment_required' });
    await assert.rejects(api.post('/x'), (e: unknown) => e instanceof ApiError && e.code === 'payment_required');
    assert.deepEqual(seen, []);
  });

  it('a 400 keeps its code and the sentence the Worker wrote for the person', async () => {
    answer(400, { error: 'invalid_url', message: 'That is not a web address.' });
    const err = await api.post('/api/calendar/subscriptions', { name: 'x', url: 'no' }).catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'invalid_url');
    assert.equal(err.message, 'That is not a web address.');
    assert.equal(err.retryable, false);
  });

  it('an answer that is not JSON is a generic error, and a 5xx is worth a retry', async () => {
    answer(502, '<html>bad gateway</html>');
    const err = await api.get('/api/anything').catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'error');
    assert.equal(err.retryable, true);
  });
});
