import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { covering, record, treeKey } from './verified.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verified-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (dir: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const commit = (dir: string) => (git(dir, 'add', '-A'), git(dir, 'commit', '-qm', 'c'), git(dir, 'rev-parse', 'HEAD'));
const init = (dir: string) => (fs.mkdirSync(dir, { recursive: true }), git(dir, 'init', '-q'), write(dir, 'a.ts', '1'), commit(dir));

test('the key follows the content, not the commit, and any edit changes it', () => {
  const repo = path.join(tmp, 'one');
  init(repo);
  write(repo, 'a.ts', '2');
  write(repo, 'new.ts', 'n');
  const dirty = treeKey(repo, repo, null, {});
  write(repo, 'docs/quality/results/run.json', '{}');
  assert.equal(treeKey(repo, repo, null, {}), dirty, 'a quality run does not change it');
  fs.rmSync(path.join(repo, 'docs'), { recursive: true });
  const head = commit(repo);
  assert.equal(treeKey(repo, repo, null, {}), dirty);
  assert.equal(treeKey(repo, repo, head, {}), dirty);
  assert.equal(git(repo, 'status', '--porcelain'), '', 'the real index is untouched');
  write(repo, 'new.ts', 'edited');
  assert.notEqual(treeKey(repo, repo, null, {}), dirty);
  assert.notEqual(treeKey(repo, repo, head, { PII_TERMS: 'x' }), dirty, 'the checks read this');
});

test('the core submodule counts, committed or not', () => {
  const root = path.join(tmp, 'cloud');
  init(root);
  const core = path.join(root, 'core');
  init(core);
  commit(root);
  const before = treeKey(root, core, null, {});
  write(core, 'a.ts', '2');
  const dirty = treeKey(root, core, null, {});
  assert.notEqual(dirty, before);
  commit(core);
  const head = commit(root);
  assert.equal(treeKey(root, core, null, {}), dirty);
  assert.equal(treeKey(root, core, head, {}), dirty);
  // as in a git hook
  process.env.GIT_DIR = path.join(root, '.git');
  try {
    assert.equal(treeKey(root, core, head, {}), dirty);
  } finally {
    delete process.env.GIT_DIR;
  }
});

test('a pass covers a later run only when it checked at least as much', () => {
  const repo = path.join(tmp, 'base');
  const first = init(repo);
  write(repo, 'a.ts', '2');
  const second = commit(repo);
  const file = path.join(tmp, 'verified.json');
  record({ key: 'k', all: false, base: second, at: 'now' }, file);
  assert.equal(covering(repo, 'k', { all: false, base: first }, file), undefined, 'this run has more to check');
  assert.equal(covering(repo, 'k', { all: true, base: null }, file), undefined);
  assert.ok(covering(repo, 'k', { all: false, base: second }, file));
  assert.equal(covering(repo, 'other', { all: false, base: second }, file), undefined);
  record({ key: 'k', all: true, base: null, at: 'now' }, file);
  assert.ok(covering(repo, 'k', { all: true, base: null }, file));
  assert.ok(covering(repo, 'k', { all: false, base: first }, file));
});
