import assert from 'node:assert/strict';
import { test } from 'node:test';
import { speedFiles } from './speed.ts';

test('server sign-in, tests and docs cannot change speed', () => {
  assert.deepEqual(speedFiles(['packages/core/worker/src/google/oauth.ts', 'packages/core/worker/test/google-routes.test.ts', 'AGENTS.md', 'docs/quality/results/run.json', 'scripts/setup.ts']), []);
});

test('screens, data routes, budgets, dependencies and unknown folders can', () => {
  const files = ['packages/core/web/src/start.tsx', 'packages/ui/src/tokens.css', 'packages/core/worker/src/routes/today.ts', 'e2e/quality/budgets.ts', 'pnpm-lock.yaml', 'packages/new/a.ts', 'scripts/quality.ts'];
  assert.deepEqual(speedFiles(files), files);
});
