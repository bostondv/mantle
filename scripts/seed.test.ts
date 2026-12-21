/**
 * Unit tests for scripts/seed.ts: the command line, the state folders a reset wipes, the images the fixtures name, and the
 * request the script posts (checked against a local stand-in for the route).
 *   tsx --test scripts/seed.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entitlements } from '../packages/shared/src/plan.ts';
import { isCloud, rootPath } from './lib/layout.ts';
import { imageUploads, isSeedCacheValid, loadFixtures, parseArgs, postSeed, restoreSeedCache, ROOT, saveSeedCache, seedCacheHash, seedInputFiles, stateDirFor, UsageError, wipeState } from './seed.ts';

describe('parseArgs', () => {
  it('defaults to the hosted entry where apps/cloud exists (else the self-hosted one), no reset, images on', () => {
    assert.deepEqual(parseArgs([]), { entry: isCloud ? 'cloud' : 'self', reset: false, url: undefined, skipImages: false, sqlOnly: undefined });
  });

  it('reads --entry, --reset, --skip-images and --sql-only', () => {
    assert.deepEqual(parseArgs(['--entry', 'self', '--reset', '--skip-images', '--sql-only', 'out.sql']), {
      entry: 'self',
      reset: true,
      url: undefined,
      skipImages: true,
      sqlOnly: 'out.sql',
    });
  });

  it('takes --url for a server already running', () => {
    assert.equal(parseArgs(['--url', 'http://localhost:5173']).url, 'http://localhost:5173');
  });

  it('refuses what it does not know, a missing value, an unknown entry, and a reset of a running server', () => {
    assert.throws(() => parseArgs(['--nope']), UsageError);
    assert.throws(() => parseArgs(['--url']), UsageError);
    assert.throws(() => parseArgs(['--url', '--reset']), UsageError);
    assert.throws(() => parseArgs(['--entry', 'moon']), UsageError);
    assert.throws(() => parseArgs(['--url', 'http://localhost:5173', '--reset']), UsageError);
  });

  it('refuses --entry cloud where there is no apps/cloud', { skip: fs.existsSync(rootPath('apps/cloud')) }, () => {
    assert.throws(() => parseArgs(['--entry', 'cloud']), UsageError);
  });
});

describe('stateDirFor', () => {
  it('is each entry’s own folder by default, and FD_STATE_DIR overrides it', () => {
    assert.equal(stateDirFor('cloud', {}), path.join(ROOT, '.wrangler/state'));
    assert.equal(stateDirFor('self', {}), path.join(ROOT, '.wrangler/state-self'));
    assert.equal(stateDirFor('cloud', { FD_STATE_DIR: '.wrangler/state-e2e-phone' }), path.join(ROOT, '.wrangler/state-e2e-phone'));
  });
});

describe('wipeState', () => {
  let dir: string;
  const folders = ['v3/do/ns', 'v3/r2/bucket', 'v3/d1/db', 'v3/kv/ns', 'v3/cache/c'];
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-seed-state-'));
    for (const f of folders) fs.mkdirSync(path.join(dir, f), { recursive: true });
    fs.writeFileSync(path.join(dir, 'v3/do/ns/object.sqlite'), 'x');
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('removes the objects, R2 and (cloud) the control plane, and keeps the key-value and cache folders', () => {
    const removed = wipeState(dir, 'cloud');
    assert.deepEqual(removed.sort(), ['v3/d1', 'v3/do', 'v3/r2']);
    assert.equal(fs.existsSync(path.join(dir, 'v3/do')), false);
    assert.equal(fs.existsSync(path.join(dir, 'v3/r2')), false);
    assert.equal(fs.existsSync(path.join(dir, 'v3/d1')), false);
    assert.equal(fs.existsSync(path.join(dir, 'v3/kv/ns')), true);
    assert.equal(fs.existsSync(path.join(dir, 'v3/cache/c')), true);
  });

  it('a second reset removes nothing, and the self entry has no control plane to remove', () => {
    assert.deepEqual(wipeState(dir, 'self'), []);
    fs.mkdirSync(path.join(dir, 'v3/d1/db'), { recursive: true });
    assert.deepEqual(wipeState(dir, 'self'), []);
    assert.equal(fs.existsSync(path.join(dir, 'v3/d1/db')), true);
  });
});

describe('fixture images', () => {
  it('every image the fixtures name is in the repository, so a seed never stops half way for a missing file', () => {
    const uploads = imageUploads(loadFixtures());
    assert.ok(uploads.length > 0);
    for (const u of uploads) assert.ok(fs.existsSync(u.file), u.file);
  });
});

describe('postSeed', () => {
  let server: http.Server;
  let origin: string;
  let received: { method?: string; contentType?: string; body?: unknown } = {};
  let replyStatus = 200;

  before(async () => {
    server = http.createServer((req, res) => {
      let text = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => (text += chunk));
      req.on('end', () => {
        received = { method: req.method, contentType: req.headers['content-type'], body: JSON.parse(text) };
        res.writeHead(replyStatus, { 'content-type': 'application/json' });
        res.end(replyStatus === 200 ? JSON.stringify({ ok: true, household: 'demo', statements: 1, images: 1 }) : '{"error":"seed_failed"}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, 'localhost', () => resolve()));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('posts the household, the statements and each image as base64, and returns the reply', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-seed-img-'));
    const file = path.join(dir, 'a.webp');
    fs.writeFileSync(file, Buffer.from([9, 8, 7]));
    try {
      replyStatus = 200;
      const reply = await postSeed(origin, 'demo', ['DELETE FROM "lists";'], [{ key: 'display/a.webp', file }]);
      assert.deepEqual(reply, { ok: true, household: 'demo', statements: 1, images: 1 });
      assert.equal(received.method, 'POST');
      assert.equal(received.contentType, 'application/json');
      assert.deepEqual(received.body, {
        household: 'demo',
        statements: ['DELETE FROM "lists";'],
        images: [{ key: 'display/a.webp', base64: Buffer.from([9, 8, 7]).toString('base64'), contentType: 'image/webp' }],
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sends the plan with the rows when the hosted seed has one, and leaves it out otherwise', async () => {
    const trial: Entitlements = {
      plan: 'trial',
      status: 'active',
      grace_until: null,
      trial_until: 1_790_000_000_000,
      limits: { members: null, frames: null, photos: null, photo_bytes: 25_000_000_000, ai_imports_per_month: 200 },
      features: { rewards: true, google_tasks: true, google_meals: true, google_backup: true },
    };
    replyStatus = 200;
    await postSeed(origin, 'demo', ['DELETE FROM "lists";'], [], trial);
    assert.deepEqual(received.body, { household: 'demo', statements: ['DELETE FROM "lists";'], images: [], entitlements: trial });
    await postSeed(origin, 'home', ['DELETE FROM "lists";'], []);
    assert.equal('entitlements' in (received.body as object), false);
  });

  it('a refusal from the route is an error that carries its status', async () => {
    replyStatus = 500;
    await assert.rejects(postSeed(origin, 'demo', ['DELETE FROM "lists";'], []), /HTTP 500/);
    replyStatus = 200;
  });
});

describe('seed cache', () => {
  it('hashes inputs deterministically and separates entry and --skip-images', () => {
    const files = seedInputFiles();
    assert.ok(files.some((f) => f.endsWith('household.example.json')));
    // the hosted entry's inputs are hashed where it exists
    const hasCloud = fs.existsSync(rootPath('apps/cloud'));
    assert.equal(files.some((f) => f.endsWith('apps/cloud/scripts/control-seed.ts')), hasCloud);
    assert.equal(files.some((f) => f.endsWith('apps/cloud/src/plans.ts')), hasCloud);
    assert.ok(files.some((f) => f.includes('/migrations/')));
    assert.equal(seedCacheHash('cloud', false, files), seedCacheHash('cloud', false, files));
    assert.notEqual(seedCacheHash('cloud', false, files), seedCacheHash('self', false, files));
    assert.notEqual(seedCacheHash('cloud', false, files), seedCacheHash('cloud', true, files));
  });

  it('a hosted seed is only reused on the day it was made (its trial is 14 days from that day); a self-hosted one is not day-bound', () => {
    const files = seedInputFiles();
    assert.notEqual(seedCacheHash('cloud', false, files, '2026-12-14'), seedCacheHash('cloud', false, files, '2026-12-15'));
    assert.equal(seedCacheHash('self', false, files, '2026-12-14'), seedCacheHash('self', false, files, '2026-12-15'));
  });

  it('saves and restores reset folders atomically while keeping kv/cache', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-seed-cache-'));
    const cacheDir = path.join(root, 'cache/cloud-abc');
    const srcState = path.join(root, 'src-state');
    const dstState = path.join(root, 'dst-state');
    try {
      for (const f of ['v3/do/ns', 'v3/r2/b', 'v3/d1/db']) fs.mkdirSync(path.join(srcState, f), { recursive: true });
      fs.writeFileSync(path.join(srcState, 'v3/do/ns/obj.sqlite'), 'fresh-do');
      fs.writeFileSync(path.join(srcState, 'v3/r2/b/img.webp'), 'fresh-r2');
      fs.writeFileSync(path.join(srcState, 'v3/d1/db/ctrl.sqlite'), 'fresh-d1');

      saveSeedCache(cacheDir, srcState, 'cloud');
      assert.equal(isSeedCacheValid(cacheDir, 'cloud'), true);

      // target has stale DO data plus kv/cache that must survive restore
      for (const f of ['v3/do/ns', 'v3/kv/k', 'v3/cache/c']) fs.mkdirSync(path.join(dstState, f), { recursive: true });
      fs.writeFileSync(path.join(dstState, 'v3/do/ns/stale.sqlite'), 'old');
      fs.writeFileSync(path.join(dstState, 'v3/kv/k/val'), 'keep-kv');
      fs.writeFileSync(path.join(dstState, 'v3/cache/c/val'), 'keep-cache');

      assert.equal(restoreSeedCache(cacheDir, dstState, 'cloud'), true);
      assert.equal(fs.existsSync(path.join(dstState, 'v3/do/ns/stale.sqlite')), false);
      assert.equal(fs.readFileSync(path.join(dstState, 'v3/do/ns/obj.sqlite'), 'utf8'), 'fresh-do');
      assert.equal(fs.readFileSync(path.join(dstState, 'v3/r2/b/img.webp'), 'utf8'), 'fresh-r2');
      assert.equal(fs.readFileSync(path.join(dstState, 'v3/d1/db/ctrl.sqlite'), 'utf8'), 'fresh-d1');
      assert.equal(fs.readFileSync(path.join(dstState, 'v3/kv/k/val'), 'utf8'), 'keep-kv');
      assert.equal(fs.readFileSync(path.join(dstState, 'v3/cache/c/val'), 'utf8'), 'keep-cache');

      // missing .complete invalidates the cache
      fs.rmSync(path.join(cacheDir, '.complete'));
      assert.equal(isSeedCacheValid(cacheDir, 'cloud'), false);
      assert.equal(restoreSeedCache(cacheDir, dstState, 'cloud'), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
