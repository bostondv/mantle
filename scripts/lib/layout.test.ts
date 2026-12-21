import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { findRoot, layout, resolveLayout } from './layout.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-layout-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A repo shaped like one of the three layouts: a package.json with workspaces at its root, plus the named folders. */
function repo(name: string, dirs: string[]): string {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
  return root;
}

describe('resolveLayout', () => {
  it('monorepo: core and apps/cloud side by side, the hosted entry by default', () => {
    const root = repo('mono', ['apps/cloud', 'apps/self', 'packages/core']);
    const l = resolveLayout(root);
    assert.equal(l.root, root);
    assert.equal(l.core, root);
    assert.equal(l.entry, 'apps/cloud');
    assert.equal(l.entryDir, path.join(root, 'apps/cloud'));
    assert.equal(l.isCloud, true);
    assert.equal(l.workerName, 'mantle');
    assert.equal(l.script('build'), 'build');
    assert.equal(l.script('db:reset'), 'db:reset');
    assert.equal(l.corePath('e2e', 'a.ts'), path.join(root, 'e2e/a.ts'));
    assert.equal(l.rootPath('apps/cloud'), path.join(root, 'apps/cloud'));
  });

  it('monorepo with FD_ENTRY=apps/self: the self-hosted entry, still under the one root', () => {
    const root = repo('mono-self', ['apps/cloud', 'apps/self', 'packages/core']);
    const l = resolveLayout(root, { FD_ENTRY: 'apps/self' });
    assert.equal(l.entry, 'apps/self');
    assert.equal(l.entryDir, path.join(root, 'apps/self'));
    assert.equal(l.isCloud, false);
    assert.equal(l.workerName, 'mantle-self');
    assert.equal(l.script('preview'), 'preview:self');
    assert.equal(l.script('db:reset'), 'db:reset:self');
  });

  it('public repo: no apps/cloud, so the self-hosted entry', () => {
    const root = repo('public', ['apps/self', 'packages/core']);
    const l = resolveLayout(root);
    assert.equal(l.core, root);
    assert.equal(l.entry, 'apps/self');
    assert.equal(l.entryDir, path.join(root, 'apps/self'));
    assert.equal(l.isCloud, false);
  });

  it('cloud repo: the core is the submodule at core/, apps/cloud stays under the root', () => {
    const root = repo('cloud', ['apps/cloud', 'core/apps/self', 'core/packages/core']);
    const l = resolveLayout(root);
    assert.equal(l.root, root);
    assert.equal(l.core, path.join(root, 'core'));
    assert.equal(l.entry, 'apps/cloud');
    assert.equal(l.entryDir, path.join(root, 'apps/cloud'));
    assert.equal(l.isCloud, true);
    assert.equal(l.corePath('packages', 'core'), path.join(root, 'core/packages/core'));
    assert.equal(l.rootPath('.dev.vars'), path.join(root, '.dev.vars'));
    const self = resolveLayout(root, { FD_ENTRY: 'apps/self' });
    assert.equal(self.entryDir, path.join(root, 'core/apps/self'));
  });

  it('a core folder without packages/core is not a submodule', () => {
    const root = repo('core-dir', ['apps/self', 'core']);
    assert.equal(resolveLayout(root).core, root);
  });

  it('refuses an FD_ENTRY it does not know, or the hosted entry where there is none', () => {
    const root = repo('refuse', ['apps/self']);
    assert.throws(() => resolveLayout(root, { FD_ENTRY: 'apps/frame' }), /apps\/cloud or apps\/self/);
    assert.throws(() => resolveLayout(root, { FD_ENTRY: 'apps/cloud' }), /no apps\/cloud/);
  });
});

describe('findRoot', () => {
  it('walks up from the working folder to the nearest package.json with workspaces', () => {
    const root = repo('walk', ['packages/core/worker']);
    fs.writeFileSync(path.join(root, 'packages/core/worker/package.json'), JSON.stringify({ name: '@fd/worker' }));
    assert.equal(findRoot(path.join(root, 'packages/core/worker'), '/nowhere'), root);
    assert.equal(findRoot(root, '/nowhere'), root);
  });

  it('stops at the nearest one: run inside the submodule and it is the root', () => {
    const root = repo('nested', ['core/packages/core']);
    fs.writeFileSync(path.join(root, 'core/package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
    assert.equal(findRoot(path.join(root, 'core/packages'), '/nowhere'), path.join(root, 'core'));
  });

  it('FD_ROOT wins over the working folder', () => {
    const root = repo('env-root', []);
    assert.equal(findRoot('/', '/nowhere', { FD_ROOT: root }), root);
  });

  it('falls back when no folder above has workspaces', () => {
    const lone = path.join(tmp, 'lone');
    fs.mkdirSync(lone, { recursive: true });
    fs.writeFileSync(path.join(lone, 'package.json'), JSON.stringify({ name: 'x' }));
    const fallback = path.join(tmp, 'fallback');
    assert.equal(findRoot(lone, fallback), fallback);
  });
});

describe('this process', () => {
  it('resolves to the repo the tests run in, with the core inside it', () => {
    assert.ok(fs.existsSync(path.join(layout.core, 'packages/core')));
    assert.ok(fs.existsSync(layout.entryDir));
  });
});
