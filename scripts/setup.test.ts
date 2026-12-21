import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { deployProblems, stripJsonc } from './lib/deploy-check.ts';
import { SELF_EXAMPLE_CONFIG } from './deploy-self.ts';
import {
  buildHouseholdFile,
  findKvNamespaceIdByTitle,
  isWorkersDevOrigin,
  normalizeOrigin,
  parseArgs,
  parseKvNamespaceId,
  parseWorkersSubdomain,
  renderSelfWranglerConfig,
  slugifyId,
} from './setup.ts';

describe('apps/self/wrangler.example.jsonc', () => {
  it('exists and ships with placeholder ids in the top level', () => {
    const raw = fs.readFileSync(SELF_EXAMPLE_CONFIG, 'utf8');
    const problems = deployProblems(raw);
    assert.ok(problems.length > 0, 'expected placeholder values in wrangler.example.jsonc');
    assert.ok(problems.some((p) => p.includes('PUBLIC_ORIGIN')));
    assert.ok(problems.some((p) => p.includes('kv_namespaces')));
    assert.ok(problems.some((p) => p.includes('ratelimits')));
  });

  it('keeps env.local configured for mocks with no REPLACE_ME values', () => {
    const raw = fs.readFileSync(SELF_EXAMPLE_CONFIG, 'utf8');
    const localProblems = deployProblems(raw, 'local');
    assert.ok(!localProblems.some((p) => p.includes('REPLACE_ME')), `unexpected REPLACE_ME in env.local: ${localProblems.join(', ')}`);
    const parsed = JSON.parse(stripJsonc(raw)) as { env: { local: { vars: Record<string, string> } } };
    assert.equal(parsed.env.local.vars.ENV, 'local');
    assert.equal(parsed.env.local.vars.CLOCK, 'fixed');
  });
});

describe('renderSelfWranglerConfig', () => {
  it('replaces top-level placeholders and preserves env.local', () => {
    const template = fs.readFileSync(SELF_EXAMPLE_CONFIG, 'utf8');
    const kvId = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
    const rendered = renderSelfWranglerConfig(template, {
      name: 'my-family',
      bucketName: 'my-family-photos',
      kvId,
      publicOrigin: 'https://my-family.example.workers.dev/',
      workersDev: true,
    });
    assert.deepEqual(deployProblems(rendered), []);
    const parsed = JSON.parse(stripJsonc(rendered)) as {
      name: string;
      workers_dev: boolean;
      r2_buckets: Array<{ bucket_name: string }>;
      kv_namespaces: Array<{ id: string }>;
      ratelimits: Array<{ name: string; namespace_id: string }>;
      vars: { PUBLIC_ORIGIN: string };
      env: { local: { vars: { ENV: string; PUBLIC_ORIGIN: string } } };
    };
    assert.equal(parsed.name, 'my-family');
    assert.equal(parsed.workers_dev, true);
    assert.equal(parsed.r2_buckets[0]?.bucket_name, 'my-family-photos');
    assert.equal(parsed.kv_namespaces[0]?.id, kvId);
    assert.equal(parsed.ratelimits.find((r) => r.name === 'LOGIN_LIMIT')?.namespace_id, '1001');
    assert.equal(parsed.ratelimits.find((r) => r.name === 'PAIR_LIMIT')?.namespace_id, '1002');
    assert.equal(parsed.vars.PUBLIC_ORIGIN, 'https://my-family.example.workers.dev');
    assert.equal(parsed.env.local.vars.ENV, 'local');
    assert.equal(parsed.env.local.vars.PUBLIC_ORIGIN, 'http://localhost:5173');
  });
});

describe('setup helpers', () => {
  it('normalizes origins and detects workers.dev', () => {
    assert.equal(normalizeOrigin('https://family.example.com/path'), 'https://family.example.com');
    assert.equal(isWorkersDevOrigin('https://mantle-self.abc.workers.dev'), true);
    assert.equal(isWorkersDevOrigin('https://family.example.com'), false);
    assert.throws(() => normalizeOrigin('ftp://family.example.com'));
  });

  it('parses KV namespace ids from JSON and text output', () => {
    const id = '0123456789abcdef0123456789abcdef';
    assert.equal(parseKvNamespaceId(JSON.stringify({ id, title: 'SHARED_CACHE' })), id);
    assert.equal(parseKvNamespaceId(`{ "binding": "SHARED_CACHE", "id": "${id}" }`), id);
    assert.equal(parseKvNamespaceId(`id = "${id}"`), id);
    assert.equal(parseKvNamespaceId('no id here'), null);
  });

  it('finds an existing KV namespace id by title', () => {
    const id = 'fedcba9876543210fedcba9876543210';
    const list = JSON.stringify([{ id, title: 'mantle-self-SHARED_CACHE' }]);
    assert.equal(findKvNamespaceIdByTitle(list, 'SHARED_CACHE'), id);
    assert.equal(findKvNamespaceIdByTitle(list, 'OTHER'), null);
  });

  it('extracts workers.dev subdomains', () => {
    assert.equal(parseWorkersSubdomain('Deployed to https://mantle-self.example-acct.workers.dev'), 'example-acct');
    assert.equal(parseWorkersSubdomain('no url'), null);
  });

  it('slugifies member ids and builds a valid household file', () => {
    assert.equal(slugifyId('Morgan Smith'), 'morgan-smith');
    assert.equal(slugifyId('!!!'), 'owner');
    const file = buildHouseholdFile({
      householdName: 'River House',
      timezone: 'America/Toronto',
      memberName: 'Morgan',
      memberEmail: 'Morgan@Example.com',
    });
    assert.equal(file.name, 'River House');
    assert.equal(file.members[0]?.id, 'morgan');
    assert.equal(file.members[0]?.email, 'morgan@example.com');
  });

  it('parses CLI flags', () => {
    const parsed = parseArgs([
      '--name', 'our-mantle',
      '--origin', 'https://our-mantle.example.com',
      '--skip-google',
      '--skip-deploy',
      '--non-interactive',
    ]);
    assert.equal(parsed.name, 'our-mantle');
    assert.equal(parsed.origin, 'https://our-mantle.example.com');
    assert.equal(parsed.skipGoogle, true);
    assert.equal(parsed.skipDeploy, true);
    assert.equal(parsed.nonInteractive, true);
  });
});
