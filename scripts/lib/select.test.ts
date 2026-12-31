import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Feature } from 'featuremap';
import { affected, importGraph, type Project } from './select.ts';

const feature = (id: string, ...owns: string[]) => ({ id, owns }) as Feature;
const web = 'packages/core/web/src';

const project: Project = {
  features: [feature('meals', `${web}/screens/meals/**`), feature('today', `${web}/screens/today/**`), feature('notes', `${web}/screens/notes/**`)],
  sharedGlobs: [`${web}/shell/**`, `${web}/sheets.ts`],
  importers: importGraph(
    new Map([
      [`${web}/screens/today/Today.tsx`, "import { week } from '../meals/weeks.ts';"],
      [`${web}/screens/meals/Meals.tsx`, "import type { T } from '../notes/types.ts';"],
      [`${web}/sheets.ts`, "const s = () => import('./screens/meals/weeks.ts');"],
      [`${web}/shell/AddMenu.tsx`, "import { add } from '../screens/notes/create.ts';"],
    ]),
  ),
  defined: new Map([['e2e/features/notes.ts', ['notes']]]),
  read: (file) => (file === 'e2e/meals.spec.ts' ? "test('x', { tag: ['@feat:meals'] }, f);" : null),
};

const ids = (...files: string[]) => {
  const sel = affected(files, project);
  return sel.all ? 'all' : sel.ids;
};

test('a file selects its own features and those that import it', () => {
  assert.deepEqual(ids(`${web}/screens/today/Today.tsx`), ['today']);
  assert.deepEqual(ids(`${web}/screens/meals/weeks.ts`), ['meals', 'today']);
  assert.deepEqual(ids(`${web}/screens/notes/types.ts`), ['notes']);
});

test('shared, unowned and shell-imported files run everything', () => {
  assert.equal(ids(`${web}/shell/AddMenu.tsx`), 'all');
  assert.equal(ids(`${web}/screens/notes/create.ts`), 'all');
  assert.equal(ids(`${web}/screens/today/Today.tsx`, 'package.json'), 'all');
  assert.equal(ids('e2e/features/perf.ts'), 'all');
});

test('changed specs and feature files select their features', () => {
  assert.deepEqual(ids('e2e/meals.spec.ts', 'e2e/features/notes.ts'), ['meals', 'notes']);
});
