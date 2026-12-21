/**
 * The household's own environment (household/env.ts): its key-value store (CACHE) and its prefix in the shared object store
 * (PHOTOS). Every call is confined: a household cannot read, write or list another household's keys or objects, and a key
 * that tries to climb out of its prefix is refused.
 */
import { describe, expect, it } from 'vitest';
import { env as bindings } from 'cloudflare:workers';
import { KvStore } from '../src/household/kv.ts';
import { scopedBucket } from '../src/household/photos.ts';
import { env, HOME, inHousehold } from './helpers.ts';

describe('the household key-value store', () => {
  it('stores text and bytes, and reads them back as text, json or bytes', async () => {
    await env.CACHE.put('kv:text', 'hello');
    await env.CACHE.put('kv:json', JSON.stringify({ a: 1 }));
    await env.CACHE.put('kv:bytes', new Uint8Array([1, 2, 3]).buffer);
    expect(await env.CACHE.get('kv:text')).toBe('hello');
    expect(await env.CACHE.get('kv:json', 'json')).toEqual({ a: 1 });
    expect(Array.from(new Uint8Array((await env.CACHE.get('kv:bytes', 'arrayBuffer'))!))).toEqual([1, 2, 3]);
    expect(await env.CACHE.get('kv:missing')).toBeNull();
  });

  it('an expiring key reads until its time, then as absent, and is not listed', async () => {
    await env.CACHE.put('kv:soon', 'x', { expirationTtl: 60 });
    const expiresAt = await inHousehold(HOME, (s) => s.sql.exec<{ expires_at: number }>("SELECT expires_at FROM _fd_kv WHERE key = 'kv:soon'").one().expires_at);
    expect(Math.abs(expiresAt - (Date.now() + 60_000))).toBeLessThan(5_000);
    expect(await env.CACHE.get('kv:soon')).toBe('x');

    await inHousehold(HOME, (s) => s.sql.exec("UPDATE _fd_kv SET expires_at = ? WHERE key = 'kv:soon'", Date.now() - 1));
    expect(await env.CACHE.get('kv:soon')).toBeNull();
    expect((await env.CACHE.list({ prefix: 'kv:' })).keys.map((k) => k.name)).not.toContain('kv:soon');
  });

  it('lists its own keys by prefix, in order, and never another household’s', async () => {
    await env.CACHE.put('lst:b', '2');
    await env.CACHE.put('lst:a', '1');
    await inHousehold('kv-other', (s) => new KvStore(s.sql).put('lst:z', '9', null));
    expect((await env.CACHE.list({ prefix: 'lst:' })).keys.map((k) => k.name)).toEqual(['lst:a', 'lst:b']);
    expect(await inHousehold('kv-other', (s) => new KvStore(s.sql).get('lst:a'))).toBeNull();
  });
});

describe('the shared object store', () => {
  it('keeps each household under its own prefix, on every call', async () => {
    const mine = scopedBucket(bindings.PHOTOS, 'scope-a');
    await mine.put('album/1.jpg', 'one');
    await mine.put('album/2.jpg', 'two');
    expect(await bindings.PHOTOS.get('h/scope-a/album/1.jpg')).not.toBeNull();
    expect(await (await mine.get('album/1.jpg'))!.text()).toBe('one');
    expect((await mine.head('album/2.jpg'))!.key).toBe('album/2.jpg');
    expect((await mine.list({ prefix: 'album/' })).objects.map((o) => o.key)).toEqual(['album/1.jpg', 'album/2.jpg']);
    await mine.delete('album/1.jpg');
    expect(await bindings.PHOTOS.get('h/scope-a/album/1.jpg')).toBeNull();
    expect(await mine.get('album/1.jpg')).toBeNull();
  });

  it('refuses keys that climb out of the prefix or are absolute, and cannot read another household’s objects', async () => {
    const mine = scopedBucket(bindings.PHOTOS, 'scope-b');
    await scopedBucket(bindings.PHOTOS, 'scope-c').put('secret.jpg', 'x');
    await expect(mine.get('../scope-c/secret.jpg')).rejects.toThrow(TypeError);
    await expect(mine.put('/abs.jpg', 'x')).rejects.toThrow(TypeError);
    await expect(mine.put('a\\b.jpg', 'x')).rejects.toThrow(TypeError);
    await expect(mine.list({ prefix: '../' })).rejects.toThrow(TypeError);

    // a key that spells another household's prefix stays under this household's own prefix
    expect(await mine.get('h/scope-c/secret.jpg')).toBeNull();
    expect((await mine.list()).objects).toEqual([]);
    expect(await bindings.PHOTOS.get('h/scope-c/secret.jpg')).not.toBeNull();
  });
});
