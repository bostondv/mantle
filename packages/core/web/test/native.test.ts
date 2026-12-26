// Native bridge contract (native.ts) and api.ts native mode behavior.
// Run with: npx tsx --test packages/core/web/test/native.test.ts
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

const mockLocation = { pathname: '/', search: '', origin: 'http://localhost', href: 'http://localhost/' };
Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {}, scrollTo() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  location: mockLocation,
});

const native = await import('../src/native.ts');
const { api, ApiError } = await import('../src/api.ts');

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  native.registerNativeBridge(null);
  mockLocation.href = 'http://localhost/';
});

describe('native bridge helpers', () => {
  it('defaults to web mode when no bridge is registered', () => {
    assert.equal(native.getNativeBridge(), null);
    assert.equal(native.isNativeApp(), false);
    assert.equal(native.resolveApiUrl('/api/today'), '/api/today');
    // no-op haptic does not throw
    native.triggerHaptic('light');
  });

  it('registers bridge, resolves relative API paths, and dispatches haptics', () => {
    const haptics: string[] = [];
    native.registerNativeBridge({
      platform: 'ios',
      apiOrigin: 'https://app.getmantle.fyi/',
      getToken: () => 'tok-123',
      onUnauthorized() {},
      haptic: (kind) => haptics.push(kind),
    });

    assert.equal(native.isNativeApp(), true);
    assert.equal(native.resolveApiUrl('/api/today'), 'https://app.getmantle.fyi/api/today');
    assert.equal(native.resolveApiUrl('api/lists'), 'https://app.getmantle.fyi/api/lists');
    assert.equal(native.resolveApiUrl('https://other.example/x'), 'https://other.example/x');

    native.triggerHaptic('success');
    native.triggerHaptic('error');
    assert.deepEqual(haptics, ['success', 'error']);
  });
});

describe('api.ts native bridge integration', () => {
  it('uses relative path, same-origin credentials, and redirects to /signin on 401 when no bridge is registered', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    await api.get('/api/today');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, '/api/today');
    assert.equal(calls[0]!.init.credentials, 'same-origin');
    const hdrs = calls[0]!.init.headers as Record<string, string>;
    assert.equal(hdrs['authorization'], undefined);

    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })) as typeof fetch;
    await assert.rejects(api.get('/api/today'), (e: unknown) => e instanceof ApiError && e.status === 401);
    assert.equal(mockLocation.href, '/signin');
  });

  it('resolves apiOrigin, sets credentials omit, attaches Bearer token, and calls onUnauthorized on 401', async () => {
    let unauthorizedCalls = 0;
    const calls: { url: string; init: RequestInit }[] = [];
    native.registerNativeBridge({
      platform: 'android',
      apiOrigin: 'https://app.getmantle.fyi',
      getToken: async () => 'home.0123456789abcdef.secret',
      onUnauthorized: () => {
        unauthorizedCalls += 1;
      },
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    await api.post('/api/lists', { title: 'Groceries' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, 'https://app.getmantle.fyi/api/lists');
    assert.equal(calls[0]!.init.credentials, 'omit');
    assert.equal((calls[0]!.init.headers as Record<string, string>)['authorization'], 'Bearer home.0123456789abcdef.secret');

    // api.file() also honors the native bridge
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response('hello', { status: 200, headers: { 'content-disposition': 'attachment; filename="export.json"' } });
    }) as typeof fetch;
    const downloaded = await api.file('/api/household/export');
    assert.equal(downloaded.filename, 'export.json');
    assert.equal(calls[1]!.url, 'https://app.getmantle.fyi/api/household/export');
    assert.equal(calls[1]!.init.credentials, 'omit');
    assert.equal((calls[1]!.init.headers as Record<string, string>)['authorization'], 'Bearer home.0123456789abcdef.secret');

    // 401 invokes bridge.onUnauthorized() instead of changing location.href
    mockLocation.href = 'capacitor://localhost/';
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })) as typeof fetch;
    await assert.rejects(api.get('/api/today'), (e: unknown) => e instanceof ApiError && e.status === 401);
    assert.equal(unauthorizedCalls, 1);
    assert.equal(mockLocation.href, 'capacitor://localhost/');
  });

  it('omits Authorization header when bridge.getToken() returns null', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    native.registerNativeBridge({
      platform: 'ios',
      apiOrigin: 'https://app.getmantle.fyi',
      getToken: () => null,
      onUnauthorized() {},
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    await api.get('/api/clock');
    assert.equal(calls[0]!.url, 'https://app.getmantle.fyi/api/clock');
    assert.equal(calls[0]!.init.credentials, 'omit');
    assert.equal((calls[0]!.init.headers as Record<string, string>)['authorization'], undefined);
  });
});
